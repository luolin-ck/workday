import {it,expect,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runLocalCodexTurn} from '../../src/main/chat/local-codex';

it.each(['complete','partial','none'])('separates public CLI activity and reconciles %s deltas with the completed answer',async mode=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-public-events-'));
 const cli=path.join(dir,'codex'), events:unknown[]=[], deltas:string[]=[];
 try{
  await fs.writeFile(cli,[
   '#!'+process.execPath,
   "const send=frame=>process.stdout.write(JSON.stringify(frame)+'\\n');",
   "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const {id,method,params}=JSON.parse(line);if(id==null)return;",
   "if(method==='initialize')return send({id,result:{}});if(method==='config/read')return send({id,result:{config:{}}});",
   "if(method==='thread/start')return send({id,result:{thread:{id:'thread'}}});if(method!=='turn/start')return;",
   "const event=(method,p)=>send({method,params:{threadId:'thread',turnId:'turn',...p}});",
   "const lifecycle=(method,type,id,props)=>event('item/'+method,{item:{type,id,...props}});",
   "lifecycle('started','agentMessage','comment',{phase:'commentary',text:''});send({id,result:{turn:{id:'turn'}}});",
   "event('item/agentMessage/delta',{itemId:'comment',delta:'Checking the file'});lifecycle('completed','agentMessage','comment',{phase:'commentary',text:'Checking the file'});",
   "event('item/reasoning/textDelta',{itemId:'r',delta:'PRIVATE'});event('rawResponseItem/completed',{item:{type:'reasoning',content:'PRIVATE'}});",
   "event('item/reasoning/summaryTextDelta',{itemId:'r',delta:'FOREIGN',summaryIndex:0,turnId:'other'});",
   "event('item/reasoning/summaryTextDelta',{itemId:'r',delta:'PUBLIC',summaryIndex:0});",
   "lifecycle('completed','reasoning','r',{summary:['PUBLIC','SECOND'],content:['PRIVATE']});",
   "lifecycle('started','contextCompaction','compact',{});lifecycle('completed','contextCompaction','compact',{});event('thread/compacted',{});",
   "lifecycle('started','agentMessage','final',{phase:'final_answer',text:''});",
   mode==='none'?'':"event('item/agentMessage/delta',{itemId:'final',delta:'"+(mode==='partial'?'DO':'DONE')+"'});",
   "lifecycle('completed','agentMessage','final',{phase:'final_answer',text:'DONE'});",
   "lifecycle('completed','agentMessage','tail',{text:'!'});event('turn/completed',{turn:{id:'turn',status:'completed'}});});",
  ].join('\n'),{mode:0o700});
  vi.stubEnv('WORKDAY_CODEX_CLI',cli);
  const result=await runLocalCodexTurn({route:{protocol:'codex-cli',sourceId:'local',sourceVersion:1,modelId:'codex-default'},baseUrl:'',secret:'',instructions:'Fixture',messages:[{role:'user',content:[{type:'text',text:'test'}]}],nativeHistory:[],tools:[],signal:AbortSignal.timeout(5000),onDelta:t=>{deltas.push(t);},onActivity:a=>{events.push(a);}});
  expect(deltas.join('')).toBe('DONE!');
  expect(result.text).toBe('DONE!');expect(JSON.stringify(result.nativeOutput)).not.toMatch(/Checking|PRIVATE|PUBLIC/);
  expect(events).toEqual(expect.arrayContaining([
   expect.objectContaining({kind:'commentary',status:'complete',text:'Checking the file'}),
   expect.objectContaining({kind:'summary',status:'complete',text:'PUBLIC\n\nSECOND'}),
   expect.objectContaining({kind:'compaction',status:'running'}),expect.objectContaining({kind:'compaction',status:'complete'}),
  ]));
  expect(events.filter((x:any)=>x.kind==='compaction')).toHaveLength(2);
  expect(JSON.stringify(events)).not.toMatch(/PRIVATE|FOREIGN/);
 }finally{vi.unstubAllEnvs();await fs.rm(dir,{recursive:true,force:true});}
});
