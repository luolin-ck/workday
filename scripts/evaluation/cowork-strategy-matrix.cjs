'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {fork}=require('node:child_process');
const {createHash,randomUUID}=require('node:crypto');
const {parseArgs}=require('node:util');
const {policies,strategyPlan,usageLedger}=require('./cowork-strategy-plan.cjs');
const frozen=require('./cowork-tool-catalog-cases.json'),extra=require('./cowork-strategy-cases.cjs');
const defaultTariffs=require('./cowork-openai-standard-2026-12-07.json');
const hash=text=>createHash('sha256').update(text).digest('hex');
const jobKey=j=>hash(JSON.stringify([j.seed,j.id,j.model,j.trial,j.arm]));
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,data)=>{const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);};
function groupPlan(plan,probe){
 const groups=new Map(),models=new Set(),probeId=plan.some(j=>j.id==='cal-01')?'cal-01':plan[0].id;
 for(const j of plan){
  if(probe&&(j.id!==probeId||j.trial!==0||models.has(j.model)))continue;
  const key=JSON.stringify([j.trial,j.id,j.model]);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(j);models.add(j.model);
 }
 return [...groups.values()];
}
function recover(j){return {type:'result',...j,status:'ambiguous',passed:false,requests:null,usage:null,completePrices:false,estimatedUSDPerAttempt:null,failure:'DISPATCH_INTERRUPTED_NO_AUTOMATIC_REPLAY'};}
function infraStop(row){
 return ['REMOTE','CREDENTIAL','MODEL_TRANSPORT','WORKER_ERROR','EVAL_CONNECTION'].includes(row.failure)||/^HTTP (401|403|404|408|429|5\d\d)$/.test(row.failure??'');
}
async function childMain({jobs,config,out}){
 const {Settings}=require('luxon');
 const {runArm,modelConnection}=require('./cowork-tool-catalog-live.cjs');
 const {offlineConnection,fixtureAdapter}=require('./cowork-strategy-offline.cjs');
 Settings.defaultZone=frozen.timezone;
 let connection;
 try {connection=config.mode==='live'?await modelConnection(jobs[0].model):offlineConnection(jobs[0].model);}
 catch {process.send({type:'halt',reason:'EVAL_CONNECTION'});return;}
 const packet=await require('./cowork-blind-packet.cjs').openBlindPacket(path.join(out,'review'));
 for(const job of jobs){
  const permitted=await new Promise(resolve=>{process.once('message',resolve);process.send({type:'claim',job});});
  if(!permitted.go)break;
  const live=config.mode==='live',ledger=live?usageLedger(config.tariffs):undefined;
  let row;
  try{row=await runArm(job,connection,{remaining:Infinity},packet,{pin:true,adapter:live?undefined:fixtureAdapter(job.id),maxOutput:config.maxOutput,effort:config.effort,dollars:ledger});}
  catch {row={...recover(job),failure:'WORKER_ERROR'};}
  const rate=config.tariffs[job.model],host=row.status==='host-only';
  const required=['inputTokens','outputTokens',...(rate?.cachedInput!==undefined?['cachedInputTokens']:[]),...(rate?.cacheWrite!==undefined?['cacheWriteTokens']:[])];
  const complete=host||!!ledger&&row.requests>0&&ledger.unpricedRequests===0&&required.every(f=>row.reportedRounds?.[f]===row.requests);
  const estimated=host?0:ledger&&ledger.calls>ledger.unpricedRequests?ledger.spentUSD:null;
  const result={...row,type:'result',mode:config.mode,estimatedUSDPerAttempt:estimated,completePrices:complete,unpricedRequests:ledger?.unpricedRequests??null};
  write(path.join(out,'results',jobKey(job)+'.json'),result);
  process.send({type:'result',job,stop:infraStop(result)?result.failure:null});
  if(infraStop(result))break;
 }
}
function pidAlive(pid){try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}
function lock(out){
 const file=path.join(out,'.run.lock');
 try{fs.writeFileSync(file,JSON.stringify({pid:process.pid,host:os.hostname()}),{flag:'wx',mode:0o600});}
 catch(e){
  if(e.code!=='EEXIST')throw e;
  const prev=json(file);assert.ok(prev.host===os.hostname()&&!pidAlive(prev.pid),'Another matrix runner is active');
  fs.unlinkSync(file);return lock(out);
 }
 return ()=>fs.rmSync(file,{force:true});
}
async function main(){
 const {values:v}=parseArgs({options:{live:{type:'boolean'},offline:{type:'boolean'},'no-budget-limit':{type:'boolean'},models:{type:'string'},cases:{type:'string'},arms:{type:'string'},repeats:{type:'string',default:'3'},seed:{type:'string',default:'20261207'},'max-output':{type:'string',default:'2048'},effort:{type:'string',default:'low'},out:{type:'string'},workers:{type:'string',default:'8'},probe:{type:'boolean'},resume:{type:'boolean'},tariffs:{type:'string'}}});
 assert.ok(!!v.live!==!!v.offline&&v['no-budget-limit']&&v.out,'Specify mode, --no-budget-limit and --out');
 const mode=v.live?'live':'offline-fixture',all=v.live?[...frozen.cases,...extra.cases].map(c=>c.id):extra.ids;
 const cases=!v.cases||v.cases==='all'?all:v.cases.split(','),models=(v.models??(v.live?'gpt-6.2-astra,gpt-6.2-sol':'synthetic-a,synthetic-b')).split(',');
 const arms=v.arms?v.arms.split(','):Object.keys(policies),repeats=Number(v.repeats),seed=Number(v.seed),workers=Number(v.workers),maxOutput=Number(v['max-output']);
 assert.ok(cases.every(c=>all.includes(c))&&Number.isSafeInteger(workers)&&workers>0&&workers<=64&&Number.isSafeInteger(maxOutput)&&maxOutput>0&&['low','medium','high'].includes(v.effort),'Invalid configuration');
 const plan=[...strategyPlan(cases,models,arms,repeats,seed)];
 const config={type:'plan',mode,cases,models,arms,repeats,seed,effort:v.effort,maxOutput,limitUSD:null,calls:null,inputCap:null,comparisonCount:plan.length,tariffs:v.live?(v.tariffs?json(v.tariffs):defaultTariffs):{}};
 const out=path.resolve(v.out);
 for(const sub of ['','started','results','review'])fs.mkdirSync(path.join(out,sub),{recursive:true,mode:0o700});
 const unlock=lock(out);let interrupted=false,reason=null,completed=0,launched=0,ambiguous=0;
 const onStop=()=>{interrupted=true;reason??='OPERATOR_STOP';};
 process.once('SIGINT',onStop);process.once('SIGTERM',onStop);
 const results=path.join(out,'matrix.jsonl'),resultPath=j=>path.join(out,'results',jobKey(j)+'.json'),startPath=j=>path.join(out,'started',jobKey(j)+'.json');
 try{
  const frozenFile=path.join(out,'plan.json');
  if(fs.existsSync(frozenFile)){assert.ok(v.resume,'Output exists. Pass --resume to continue without replay');assert.deepEqual(json(frozenFile),config,'Output belongs to a different evaluation plan');}
  else write(frozenFile,config);
  const tmp=results+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(config)+'\n',{flag:'wx',mode:0o600});
  const accounted=new Set();
  const record=(j,file=results)=>{
   if(accounted.has(jobKey(j)))return;
   const row=json(resultPath(j));
   assert.equal(jobKey(row),jobKey(j));
   fs.appendFileSync(file,JSON.stringify(row)+'\n');accounted.add(jobKey(j));completed++;if(row.status==='ambiguous')ambiguous++;
  };
  for(const job of plan){
   if(!fs.existsSync(resultPath(job))&&fs.existsSync(startPath(job))){
    const pending=json(startPath(job));
    assert.ok(!pidAlive(pending.pid),'Interrupted worker still active, resume after worker exits');
    write(resultPath(job),recover(job));
   }
   if(fs.existsSync(resultPath(job)))record(job,tmp);
  }
  fs.renameSync(tmp,results);
  const groups=groupPlan(plan,!!v.probe).map(g=>g.filter(j=>!accounted.has(jobKey(j)))).filter(g=>g.length);
  function runGroup(jobs){
   return new Promise(resolve=>{
    const child=fork(__filename,['--worker'],{stdio:['ignore','ignore','ignore','ipc']});let active;
    child.on('message',message=>{
     if(message.type==='halt'){reason??=message.reason;interrupted=true;}
     if(message.type==='claim'){
      active=message.job;
      if(interrupted){child.send({go:false});active=undefined;return;}
      assert.ok(jobs.some(j=>jobKey(j)===jobKey(active)));
      fs.writeFileSync(startPath(active),JSON.stringify({pid:child.pid,job:active,at:new Date().toISOString()}),{flag:'wx',mode:0o600});
      launched++;child.send({go:true});
     }
     if(message.type==='result'){
      record(message.job);active=undefined;
      if(message.stop){reason??=message.stop;interrupted=true;}
      console.log(JSON.stringify({type:'progress',completed,total:plan.length,job:message.job,stop:message.stop}));
     }
    });
    child.on('error',()=>{reason??='WORKER_ERROR';interrupted=true;});
    child.on('exit',code=>{
     if(active){if(!fs.existsSync(resultPath(active)))write(resultPath(active),recover(active));record(active);}
     if(code!==0){reason??='WORKER_EXIT';interrupted=true;}
     resolve();
    });
    child.send({jobs,config,out});
   });
  }
  // Finish each repetition before allowing later repetitions to claim their jobs.
  for(let trial=0;trial<repeats&&!interrupted;trial++){
   const stage=groups.filter(g=>g[0].trial===trial);let next=0;
   const consumers=Array.from({length:Math.min(workers,stage.length)},async()=>{while(!interrupted&&next<stage.length)await runGroup(stage[next++]);});
   await Promise.all(consumers);
  }
  const summary={type:'matrix-status',mode,completed,total:plan.length,newAttempts:launched,ambiguous,stopped:reason,probe:!!v.probe};
  write(path.join(out,'status.json'),summary);console.log(JSON.stringify(summary));if(interrupted||ambiguous)process.exitCode=2;
 }finally{unlock();process.removeListener('SIGINT',onStop);process.removeListener('SIGTERM',onStop);}
}
module.exports={groupPlan,jobKey,recover,infraStop};
if(require.main===module){
 if(process.argv.includes('--worker')){
  process.on('disconnect',()=>process.exit(1));
  process.once('message',data=>childMain(data).then(()=>process.exit(0),()=>{process.send({type:'halt',reason:'WORKER_ERROR'},()=>process.exit(1));}));
 }else main().catch(e=>{console.error(e.code==='ERR_ASSERTION'?e.message:e.code??e.name);process.exitCode=2;});
}
