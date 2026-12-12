import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ARTIFACT_LIMITS,ArtifactService,validateArtifactBackup} from '../../src/main/cowork/artifact-service';

let directory:string,service:ArtifactService;const workId=randomUUID(),otherWorkId=randomUUID();
const html='<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title><style>body { color: #123; }</style></head><body><h1 id="report">Fixture report</h1><a href="#report">Back</a></body></html>';
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
beforeEach(async()=>{directory=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-artifact-test-')));service=new ArtifactService(directory);});
afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllGlobals();await fs.rm(directory,{recursive:true,force:true});});

it('writes actual immutable files and validates their bytes, hash and ownership',async()=>{
 const artifact=await service.write(workId,{name:'报告.html',content:html});expect(artifact.id).toMatch(/^[a-f0-9-]{36}$/);expect(artifact).toMatchObject({workId,name:'报告.html',revision:1,mime:'text/html',bytes:Buffer.byteLength(html),sha256:hash(html)});
 const checked=await service.validate(workId,artifact);expect(checked.validation.status).toBe('valid');const file=await service.path(workId,artifact);expect(file.startsWith(path.join(directory,'work-artifacts',workId)+path.sep)).toBe(true);expect(await fs.readFile(file,'utf8')).toBe(html);expect(await service.read(workId,artifact)).toEqual({text:html,mime:'text/html'});
});
it('allocates unique monotonic same-name revisions concurrently and after restart',async()=>{
 const services=[service,new ArtifactService(directory)];const artifacts=await Promise.all(Array.from({length:6},(_,index)=>services[index%2].write(workId,{name:'note.md',content:'revision '+index})));expect(artifacts.map(a=>a.revision).sort((a,b)=>a-b)).toEqual([1,2,3,4,5,6]);expect(new Set(artifacts.map(a=>a.id)).size).toBe(6);const next=await new ArtifactService(directory).write(workId,{name:'note.md',content:'later'});expect(next.revision).toBe(7);for(const artifact of artifacts)expect((await service.read(workId,artifact)).text).toMatch(/^revision /);
});
it.each(['../outside.html','/tmp/out.html','sub/file.txt','sub\\file.txt','.hidden.txt','bad.js','nul\0.txt','alternate:stream.txt'])('rejects unsafe or unsupported output name %j before writing',async name=>{await expect(service.write(workId,{name,content:'fixture'})).rejects.toThrow();});
it('rejects forged paths, work ownership and metadata even if a real file exists',async()=>{
 const artifact=await service.write(workId,{name:'note.txt',content:'fixture'});for(const fake of [{...artifact,relativePath:'../outside.txt'},{...artifact,workId:otherWorkId},{...artifact,id:randomUUID()},{...artifact,name:'other.txt'},{...artifact,sha256:'0'.repeat(64)},{...artifact,bytes:99}])await expect(service.read(workId,fake)).rejects.toThrow();await expect(service.path(otherWorkId,artifact)).rejects.toThrow();
});
it('detects disk tampering on read, path, validation and export',async()=>{
 const artifact=await service.write(workId,{name:'note.txt',content:'fixture'});await fs.writeFile(path.join(directory,artifact.relativePath),'changed');for(const operation of [()=>service.read(workId,artifact),()=>service.path(workId,artifact),()=>service.validate(workId,artifact),()=>service.export(workId,artifact)])await expect(operation()).rejects.toThrow();
});
it('exports and imports exact files idempotently while rejecting corrupted bytes',async()=>{
 const artifact=await service.write(workId,{name:'note.md',content:'# Fixture'}),backup=await service.export(workId,artifact);expect(backup.base64).toBe(Buffer.from('# Fixture').toString('base64'));
 const target=path.join(directory,'restored');await fs.mkdir(target);const restored=new ArtifactService(target);await restored.import(workId,backup.artifact,backup.base64);await restored.import(workId,backup.artifact,backup.base64);expect(await restored.read(workId,backup.artifact)).toEqual({text:'# Fixture',mime:'text/markdown'});
 await expect(restored.import(workId,backup.artifact,Buffer.from('other').toString('base64'))).rejects.toThrow();await expect(restored.import(workId,backup.artifact,'%%%')).rejects.toThrow();
});
it('returns concrete static validation failures for empty and non-standalone HTML',async()=>{
 for(const [name,content] of [['empty.txt','   '],['snippet.html','<h1>fragment</h1>'],['remote.html','<!doctype html><html><body><img src="https://fixture.invalid/image.png"></body></html>'],['missing.html','<!doctype html><html><body><a href="missing.txt">Missing</a></body></html>']]){const artifact=await service.write(workId,{name,content}),checked=await service.validate(workId,artifact);expect(checked.validation.status).toBe('invalid');expect(checked.validation.errors.length).toBeGreaterThan(0);await expect(service.path(workId,artifact)).rejects.toThrow();}
});
it('validates backup previews synchronously without writes and rejects forged metadata or encoding',async()=>{
 const artifact=await service.write(workId,{name:'note.txt',content:'preview'}),backup=await service.export(workId,artifact),before=await fs.readdir(directory,{recursive:true});expect(validateArtifactBackup(workId,backup.artifact,backup.base64)).toBeUndefined();expect(await fs.readdir(directory,{recursive:true})).toEqual(before);
 for(const [fake,bytes] of [[{...artifact,workId:otherWorkId},backup.base64],[{...artifact,mime:'text/html'},backup.base64],[{...artifact,relativePath:'../../outside.txt'},backup.base64],[{...artifact,sha256:'0'.repeat(64)},backup.base64],[artifact,backup.base64+'\n'],[artifact,'A===']] as const)expect(()=>validateArtifactBackup(workId,fake as typeof artifact,bytes)).toThrow();
 const target=path.join(directory,'empty-target');await fs.mkdir(target);await expect(new ArtifactService(target).import(workId,artifact,'%%%')).rejects.toThrow();expect(await fs.readdir(target)).toEqual([]);
});
it('rejects invalid UTF-8, NUL, unpaired Unicode and oversized input before publication',async()=>{
 for(const content of ['x'.repeat(ARTIFACT_LIMITS.fileBytes+1),'bad\0data','\ud800'])await expect(service.write(workId,{name:'note.txt',content})).rejects.toThrow();
 const valid=await service.write(workId,{name:'valid.txt',content:'x'}),bytes=Buffer.from([0xff]),forged={...valid,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};expect(()=>validateArtifactBackup(workId,forged,bytes.toString('base64'))).toThrow('UTF-8');
});
it('round-trips a file at the exact supported byte limit',async()=>{
 const content='x'.repeat(ARTIFACT_LIMITS.fileBytes),artifact=await service.write(workId,{name:'limit.txt',content}),backup=await service.export(workId,artifact);expect(()=>validateArtifactBackup(workId,artifact,backup.base64)).not.toThrow();const target=path.join(directory,'limit-restore');await fs.mkdir(target);const restored=new ArtifactService(target);await restored.import(workId,artifact,backup.base64);expect((await restored.read(workId,artifact)).text).toBe(content);
});
it('refuses symlinked managed roots, work directories and configured data roots',async()=>{
 const outside=path.join(directory,'outside');await fs.mkdir(outside);await fs.symlink(outside,path.join(directory,'work-artifacts'));
 await expect(service.write(workId,{name:'note.txt',content:'x'})).rejects.toThrow();expect(await fs.readdir(outside)).toEqual([]);await fs.unlink(path.join(directory,'work-artifacts'));await fs.mkdir(path.join(directory,'work-artifacts'));await fs.symlink(outside,path.join(directory,'work-artifacts',workId));
 await expect(service.write(workId,{name:'note.txt',content:'x'})).rejects.toThrow();expect(await fs.readdir(outside)).toEqual([]);
 const alias=path.join(directory,'alias');await fs.symlink(outside,alias);await expect(new ArtifactService(alias).write(workId,{name:'note.txt',content:'x'})).rejects.toThrow();
});
it.each(['content','manifest','directory'])('rejects a symlink replacing the artifact %s',async kind=>{
 const artifact=await service.write(workId,{name:'note.txt',content:'fixture'}),artifactDirectory=path.dirname(path.join(directory,artifact.relativePath)),target=kind==='content'?path.join(directory,artifact.relativePath):kind==='manifest'?path.join(artifactDirectory,'manifest.json'):artifactDirectory,moved=target+'-original';await fs.rename(target,moved);await fs.symlink(moved,target);
 for(const operation of [()=>service.read(workId,artifact),()=>service.path(workId,artifact),()=>service.export(workId,artifact),()=>service.import(workId,artifact,Buffer.from('fixture').toString('base64'))])await expect(operation()).rejects.toThrow();
});
it('does not publish partial state when atomic rename fails, and preserves previous revisions',async()=>{
 const first=await service.write(workId,{name:'note.txt',content:'first'}),rename=vi.spyOn(fs,'rename').mockRejectedValueOnce(Object.assign(Error('simulated disk failure'),{code:'ENOSPC'}));await expect(service.write(workId,{name:'note.txt',content:'second'})).rejects.toThrow('simulated disk failure');rename.mockRestore();
 const workDirectory=path.join(directory,'work-artifacts',workId);expect((await fs.readdir(workDirectory)).filter(name=>/^[a-f0-9-]{36}$/.test(name))).toEqual([first.id]);expect((await service.read(workId,first)).text).toBe('first');const next=await service.write(workId,{name:'note.txt',content:'third'});expect(next.revision).toBe(3);expect((await service.validate(workId,next)).validation.status).toBe('valid');
});
it('never overwrites an imported ID with different internally valid content',async()=>{
 const artifact=await service.write(workId,{name:'note.txt',content:'first'}),changed={...artifact,bytes:6,sha256:hash('second')};await expect(service.import(workId,changed,Buffer.from('second').toString('base64'))).rejects.toThrow();expect((await service.read(workId,artifact)).text).toBe('first');
 const otherId=randomUUID(),sameRevision={...artifact,id:otherId,relativePath:`work-artifacts/${workId}/${otherId}/content.txt`};await expect(service.import(workId,sameRevision,Buffer.from('first').toString('base64'))).rejects.toThrow('版本');
});
it.each([
 '<script>fetch("https://fixture.invalid")</script>',
 '<img src="data:image/png;base64,eA==" onerror="alert(1)">',
 '<a href="java&#x73;cript:alert(1)">Bad</a>',
 '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
 '<img src="data:text/html;base64,eA==">',
 '<style>@import "https://fixture.invalid/style.css";</style>',
 '<div style="background:u\\72l(https://fixture.invalid/x)">Bad</div>',
 '<meta http-equiv="refresh" content="0;url=https://fixture.invalid">',
 '<base href="file:///private/">',
 '<img srcset="https://fixture.invalid/x 1x">',
 '<a href="#missing">Missing</a>',
 '<svg><animate attributeName="href" values="javascript:alert(1)"></animate></svg>'
])('keeps active content or unresolved dependencies from opening %#',async content=>{
 const artifact=await service.write(workId,{name:'unsafe.html',content:'<!doctype html><html><body>'+content+'</body></html>'}),checked=await service.validate(workId,artifact);expect(checked.validation.status).toBe('invalid');await expect(service.path(workId,artifact)).rejects.toThrow('静态');expect((await service.read(workId,artifact)).text).toContain(content);
});
it('allows inline data, internal anchors and explicit external citations without fetching anything',async()=>{
 const fetch=vi.fn(()=>{throw Error('must not fetch');});vi.stubGlobal('fetch',fetch);const document='<!doctype html><html><body><div id="section">Fixture</div><a href="#section">Back</a><a href="https://fixture.invalid/source">Source</a><img src="data:image/png;base64,iVBORw0KGgo="></body></html>',artifact=await service.write(workId,{name:'inline.html',content:document}),checked=await service.validate(workId,artifact);expect(checked.validation.status).toBe('valid');expect(await service.path(workId,artifact)).toContain(artifact.id);expect(fetch).not.toHaveBeenCalled();expect(checked.validation.checks.join(' ')).toContain('静态');
});
