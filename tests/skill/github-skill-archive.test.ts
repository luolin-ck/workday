import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {expect,it} from 'vitest';
import {decodeSkillArchive} from '../../src/main/skill/github-skill-archive';

const revision='15ac'.repeat(10);
const root='skills-main/';
const binary=Buffer.from([0,255,10,13]);

function entry(name:string,kind='0',body:Buffer=Buffer.alloc(0),mode=0o664,prefix=''){
 const header=Buffer.alloc(512);
 const octal=(value:number,width:number)=>value.toString(8).padStart(width,'0');
 header.write(name,0);
 header.write(octal(mode,7),100);
 header.write(octal(body.length,11),124);
 header.fill(32,148,156);
 header.write(kind,156);
 header.write('ustar\0'+'00',257);
 header.write(prefix,345);
 header.write(octal(header.reduce((sum,byte)=>sum+byte,0),7)+'\0',148);
 return Buffer.concat([header,body,Buffer.alloc((512-body.length%512)%512)]);
}

const pax=entry('pax_global_header','g',Buffer.from('52 comment='+revision+'\n'));
const folder=entry(root,'5');
const file=entry(root+'SKILL.md','0',Buffer.from('原文\r\n'));
const archive=(...entries:Buffer[])=>gzipSync(Buffer.concat([...entries,Buffer.alloc(1024)]));

it('binds the GitHub revision and keeps original bytes, nested USTAR paths and executable bits',()=>{
 const bytes=archive(pax,folder,file,entry(root+'scripts/','5'),entry('原件.bin','0',binary,0o775,root+'scripts'));
 const unpacked=decodeSkillArchive(bytes);
 expect(unpacked.revision).toBe(revision);
 expect(Object.keys(unpacked.tree)).toEqual(['SKILL.md','scripts/原件.bin']);
 expect(unpacked.tree['SKILL.md'].mode).toBe(0o644);
 expect(Buffer.from(unpacked.tree['SKILL.md'].data,'base64').toString()).toBe('原文\r\n');
 expect(unpacked.tree['scripts/原件.bin']).toEqual({
  encoding:'base64',mode:0o755,data:binary.toString('base64'),sha256:createHash('sha256').update(binary).digest('hex')
 });
});

it.each([
 ['no revision',archive(folder,file)],
 ['bad revision',archive(entry('pax_global_header','g',Buffer.from('52 comment='+'x'.repeat(40)+'\n')),folder,file)],
 ['extra metadata',archive(pax,folder,pax,file)],
 ['PAX path override',archive(pax,folder,entry(root+'path','x',Buffer.from('14 path=../x\n')),file)],
 ['wrong root',archive(pax,folder,entry('other/SKILL.md'))],
 ['parent traversal',archive(pax,folder,entry(root+'../SKILL.md'))],
 ['unsafe directory',archive(pax,folder,entry(root+'../','5'),file)],
 ['hidden header bytes',archive(pax,folder,entry(root+'SKILL.md\0shadow'))],
 ['missing parent',archive(pax,folder,entry(root+'missing/file'))],
 ['backslash',archive(pax,folder,entry(root+'a\\b'))],
 ['sparse archive',archive(pax,folder,file,entry(root+'sparse','S'))],
 ['symbolic link',archive(pax,folder,file,entry(root+'link','2'))],
 ['hard link',archive(pax,folder,file,entry(root+'link','1'))],
 ['exact duplicate',archive(pax,folder,file,file)],
 ['case collision',archive(pax,folder,file,entry(root+'skill.md'))],
 ['canonical collision',archive(pax,folder,entry(root+'é'),entry(root+'e\u0301'))],
 ['directory collision',archive(pax,folder,file,entry(root+'SKILL.md/','5'))],
 ['invalid USTAR checksum',archive(pax,folder,Buffer.from(file).fill(97,1,2))],
 ['missing end markers',gzipSync(Buffer.concat([pax,folder,file]))],
 ['trailing entries after end markers',archive(pax,folder,file,Buffer.alloc(1024),entry(root+'hidden'))],
 ['truncated file',gzipSync(Buffer.concat([pax,folder,file.subarray(0,515)]))],
 ['extra mode flags',archive(pax,folder,entry(root+'suid','0',binary,0o4755))],
 ['LFS pointer',archive(pax,folder,file,entry(root+'asset','0',Buffer.from('version https://git-lfs.github.com/spec/v1\n')))]
])('rejects %s',(_,bytes)=>{
 expect(()=>decodeSkillArchive(bytes)).toThrow(/无效的 Skill 归档/);
});

it('bounds compressed and expanded sizes before building a tree',()=>{
 expect(()=>decodeSkillArchive(Buffer.alloc((8<<20)+1))).toThrow(/8 MiB/);
 const oversized=gzipSync(Buffer.alloc((16<<20)+1));
 expect(()=>decodeSkillArchive(oversized)).toThrow(/16 MiB/);
 expect(()=>decodeSkillArchive(archive(pax,folder,file).subarray(0,-4))).toThrow();
});
