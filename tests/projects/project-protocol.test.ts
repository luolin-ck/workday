import {it,expect} from 'vitest';
import {parseProjectTool} from '../../src/main/projects/project-protocol';

it('allows strict scoped queries and one local file proposal through the WorkDay tool',()=>{
 const read={source:'local',operation:'read',path:'src/file'};
 expect(parseProjectTool(read)).toEqual(read);
 for(const value of [{...read,projectId:'elsewhere'},{...read,source:'remote'},{...read,operation:'write'},{...read,offset:-1},{...read,query:'unused'},{...read,operation:'search'}])expect(()=>parseProjectTool(value)).toThrow();
 const proposal={source:'local',operation:'propose',path:'src/file.txt',content:'new',expectedHash:null};
 expect(parseProjectTool(proposal)).toEqual(proposal);
 for(const value of [{...proposal,source:'github'},{...proposal,operation:'delete'},{...proposal,root:'/tmp'},{...proposal,command:'git push'},{...proposal,expectedHash:'bad'}])expect(()=>parseProjectTool(value)).toThrow();
});

it('allows deep continuation offsets for local reads only',()=>{
 const read={source:'local',operation:'read',path:'src/log.txt',offset:2**32+7};
 expect(parseProjectTool(read)).toEqual(read);
 for(const invalid of [{...read,source:'github'},{...read,offset:Number.MAX_SAFE_INTEGER+1},{...read,offset:0.5},{...read,operation:'list'}])
  expect(()=>parseProjectTool(invalid)).toThrow();
});
