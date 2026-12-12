'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');

const current=path.resolve(__dirname,'../..');
const reference=process.argv[2];
assert.ok(reference&&path.isAbsolute(reference),'Pass the pre-upgrade application resource directory');
const modules=root=>({
 ...require(path.join(root,'dist/main/storage/store')),
 ...require(path.join(root,'dist/main/storage/credentials')),
 ...require(path.join(root,'dist/main/service')),
 ...require(path.join(root,'dist/shared/types')),
});
const policy={version:2,compactCatalog:true,discovery:true,feedback:true,memory:true};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function environment(mod,directory,active){
 await fs.mkdir(directory,{recursive:true});
 const io={bytes:0,writes:0};
 const store=await mod.Store.open(path.join(directory,'workday.sqlite'),async(file,data)=>{
  io.bytes+=data.byteLength;io.writes++;await mod.atomicWrite(file,data);
 });
 const credentials=new mod.Credentials(path.join(directory,'credentials.json'),{isEncryptionAvailable:()=>false});await credentials.init();
 let chosen=null,offeredPage=false,readPage=false;
 const run=async input=>{
  assert.equal(input.baseUrl,'https://fixtures.invalid/v1');
  const make=(name,args)=>{
   const call={id:randomUUID(),name,arguments:JSON.stringify(args)};
   return {text:'',calls:[call],nativeOutput:[{type:'function_call',call_id:call.id,name,arguments:call.arguments}]};
  };
  const previous=input.nativeHistory;
  if(input.tools.length===1&&input.tools[0].name==='workday_skill_read')return make('workday_skill_read',{skillId:input.tools[0].parameters.properties.skillId.enum[0],path:'SKILL.md'});
  if(!previous.some(item=>item.name==='workday_tasks_list'))return make('workday_tasks_list',{limit:80});
  const output=previous.filter(item=>item.type==='function_call_output').at(-1);
  const value=JSON.parse(output.output);
  if(active&&value.tool==='workday_result_read'){offeredPage=input.tools.some(t=>t.name===value.tool);return make(value.tool,{ref:value.ref,offset:0,limit:800});}
  const content=active?value.text:output.output;assert.ok(content.includes('fixture-task'));readPage=true;
  return {text:'已核对合成待办。',calls:[],nativeOutput:[{type:'message',role:'assistant',content:[{type:'output_text',text:'已核对合成待办。'}]}],usage:{inputTokens:150,outputTokens:6}};
 };
 const service=new mod.AppService(store,credentials,{openBackup:async()=>chosen},directory,run,{globalSkillRoot:null,globalHarnessRoot:null});
 return {service,store,io,choose:file=>{chosen=file;},flags:()=>({offeredPage,readPage}),dispose:async()=>{await service.dispose();store.close();}};
}

async function produce(mod,e,active){
 const {store,service}=e;
 const source=await service.call('sources.save',{name:'隔离对照',baseUrl:'https://fixtures.invalid/v1',protocol:'responses',models:[{id:'fixture',name:'Fixture',supportsTools:true}]});
 const model={sourceId:source.id,modelId:'fixture'};
 await service.call('knowledge.setAutoMemory',{enabled:false});
 if(active)await service.call('settings.executionPolicy',{model,scope:'personal',policy});
 const when=new Date().toISOString();
 await store.transaction(()=>{for(let i=0;i<75;i++)store.put('tasks',{id:randomUUID(),version:1,createdAt:when,updatedAt:when,title:'fixture-task '+i+' '+'甲乙丙丁'.repeat(20),notes:'synthetic',date:'2026-12-07',dueDate:null,priority:'P2',projectId:null,completed:false,completedDate:null,deletedAt:null});});
 const c=await service.call('conversations.create',{projectId:null,date:null,model});
 e.io.bytes=0;e.io.writes=0;
 const send=await service.call('chat.send',{conversationId:c.id,text:'核对合成待办',model,context:mod.emptyContext()});
 for(let n=0;n<400&&store.get('requests',send.requestId).status==='running';n++)await delay(25);
 const req=store.get('requests',send.requestId);assert.equal(req.status,'complete',req.error);
 assert.ok(e.flags().readPage);assert.equal(e.flags().offeredPage,active);
 const work=store.get('workSessions',req.workId);
 if(active){
  assert.ok(Object.values(work.runtime.policies).some(p=>p.memory));assert.ok(work.runtime.restored);
  assert.ok(!JSON.stringify(work.runtime.agents).includes('fixture-task'));
 }
 return {backup:await service.backup(),id:work.id,writes:{...e.io}};
}

async function restore(mod,e,backup,folder,name){
 const file=path.join(folder,name+'.json');await fs.writeFile(file,JSON.stringify(backup));e.choose(file);
 const preview=await e.service.call('data.validate',{});
 const copy=await e.service.call('data.restoreCopy',{token:preview.token});
 const restored=await mod.Store.open(path.join(copy.path,'workday.sqlite'));
 try{
  const works=restored.list('workSessions');assert.equal(works.length,1);assert.equal(works[0].status,'completed');
  assert.ok(!works[0].runtime);assert.equal(restored.list('grants').length,0);assert.equal(restored.list('requests').length,0);
  assert.ok(!restored.list('settings').some(row=>row.id==='execution-policies'));
 }finally{restored.close();}
}

(async()=>{
 const directory=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-execution-compat-')));
 const old=modules(reference),next=modules(current);let a,b,rollback;
 try{
  a=await environment(old,path.join(directory,'old'),false);b=await environment(next,path.join(directory,'new'),true);
  const legacy=await produce(old,a,false),candidate=await produce(next,b,true);
  await restore(next,b,legacy.backup,directory,'upgrade');
  await restore(old,a,candidate.backup,directory,'downgrade');
  const saved=structuredClone(b.store.get('workSessions',candidate.id));saved.status='paused';
  await b.store.transaction(()=>b.store.put('workSessions',saved));
  await fs.mkdir(path.join(directory,'rollback'));await fs.copyFile(b.store.file,path.join(directory,'rollback/workday.sqlite'));
  rollback=await environment(old,path.join(directory,'rollback'),false);
  await assert.rejects(()=>rollback.service.works.prepareResume(candidate.id),/仅供查看/);
  await b.service.works.prepareResume(candidate.id);assert.equal(b.service.works.get(candidate.id).status,'running');
  console.log(JSON.stringify({passed:true,oldReadsNewBackup:true,newReadsOldBackup:true,oldBlocksV2Resume:true,newResumesV2:true,
   baselineDatabaseWrites:legacy.writes,candidateDatabaseWrites:candidate.writes,isolated:true,externalRequests:0}));
 }finally{for(const e of [a,b,rollback])if(e)await e.dispose();await fs.rm(directory,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
