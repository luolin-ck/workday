'use strict';

const assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {parseArgs}=require('node:util');
const {runArm,modelConnection}=require('./cowork-tool-catalog-live.cjs');
const {fixtureAdapter}=require('./cowork-strategy-offline.cjs');
const tariffs=require('./cowork-openai-standard-2026-12-07.json');
const hash=value=>createHash('sha256').update(value).digest('hex');
const rank=(seed,value)=>hash(JSON.stringify([seed,value]));
const median=values=>quantile(values,.5);
function quantile(a,q){
 if(!a.length)return null;
 const sorted=[...a].sort((x,y)=>x-y),p=q*(sorted.length-1),lo=Math.floor(p);
 return sorted[lo]+(sorted[Math.ceil(p)]-sorted[lo])*(p-lo);
}
function blocks(models,repeats,seed){
 assert.ok(models.length&&new Set(models).size===models.length&&Number.isSafeInteger(repeats)&&repeats>0&&Number.isSafeInteger(seed));
 const cohorts=models.flatMap(model=>['baseline','combined'].map(arm=>({model,arm}))).sort((a,b)=>rank(seed,a).localeCompare(rank(seed,b)));
 return cohorts.flatMap((c,i)=>Array.from({length:repeats},(_,trial)=>({...c,trial,
   order:(i+trial)%2?['primed','fresh']:['fresh','primed']}))).sort((a,b)=>rank(seed,a).localeCompare(rank(seed,b)));
}

const material=Array.from({length:160},(_,i)=>
 '合成周会纪要 '+String(i+1).padStart(3,'0')+'。资料员已复核本期任务数量、分配责任和归档日期；交接人员在下周会议上再次核对。'+
 '本条是用于测试前缀缓存的办公样本，没有真实人员、业务或客户数据。').join('\n');
function probeInput(block,condition,runId,snapshot,connection){
 const key=hash(JSON.stringify([runId,block.model,block.arm,block.trial,condition==='fresh'?'fresh':'warm']));
 const prefix='Synthetic cache experiment '+key+'. Do not call tools. Output only the code requested in the last user message.\n'+material+
   '\n核对码甲：WD-CACHE-A。核对码乙：WD-CACHE-B。\n'+snapshot.instructions;
 const prompt=condition==='warmup'?'请仅给出材料末尾的核对码甲。':'请仅给出材料末尾的核对码乙。';
 const {source,credentials}=connection;
 return {prefixHash:hash(JSON.stringify([prefix,snapshot.tools])),materialHash:hash(material),input:{
  route:{sourceId:source.id,sourceVersion:source.configVersion,modelId:block.model,protocol:source.protocol??'responses'},
  secret:credentials.get('source:'+source.id),baseUrl:source.baseUrl,instructions:prefix,messages:[{role:'user',content:[{type:'text',text:prompt}]}],
  nativeHistory:[],tools:snapshot.tools,signal:AbortSignal.timeout(120000),outputLimit:512,reasoningEffort:'low'}};
}

// Unknown cache fields leave intervals. Cache writes with unspecified retention can
// span the two published rates. These are Standard list-price estimates, never invoices.
function usageCost(usage,rate){
 if(!usage||![usage.inputTokens,usage.outputTokens].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
 const input=usage.inputTokens,output=usage.outputTokens,cached=usage.cachedInputTokens,writes=usage.cacheWriteTokens;
 if([cached,writes].some(v=>v!==undefined&&(!Number.isSafeInteger(v)||v<0))||(cached??0)+(writes??0)>input)return null;
 const long=Number.isFinite(rate.shortContext)&&input>rate.shortContext,im=long?rate.longInputMultiplier:1,om=long?rate.longOutputMultiplier:1;
 const cache=rate.cachedInput??rate.input,write=rate.cacheWrite??rate.input,writeMax=rate.maxCacheWrite??write;
 const remainder=input-(cached??0)-(writes??0),unit=[rate.input,...(cached===undefined?[cache]:[]),...(writes===undefined?[write,writeMax]:[])];
 const total=(r,w)=>Number((((cached??0)*cache*im+(writes??0)*w*im+remainder*r*im+output*rate.output*om)/1e6).toFixed(10));
 const minimumUSD=total(Math.min(...unit),write),maximumUSD=total(Math.max(...unit),writeMax);
 return {minimumUSD,maximumUSD,exact:minimumUSD===maximumUSD};
}

async function runBlock(block,runId,snapshot,connection,rate,runner,emit){
 let primingConfirmed=false;
 for(const condition of ['warmup',...block.order]){
  const {input,prefixHash,materialHash}=probeInput(block,condition,runId,snapshot,connection);
  const started=performance.now(),startedUTC=new Date().toISOString();let usage=null,error=null,correct=false;
  try{
   const response=await runner(input);usage=response.usage??null;
   correct=response.calls.length===0&&response.text.trim()===(condition==='warmup'?'WD-CACHE-A':'WD-CACHE-B');
  }catch(e){error=typeof e.code==='string'&&/^[A-Z][A-Z0-9_]{1,60}$/.test(e.code)?e.code:'MODEL_REQUEST_FAILED';}
  const row={type:'probe',model:block.model,arm:block.arm,trial:block.trial,condition,startedUTC,latencyMs:Math.round(performance.now()-started),
   prefixHash,materialHash,nativeTools:snapshot.tools.length,primingConfirmed:condition==='primed'?primingConfirmed:null,
   correct,error,usage,standardPrice:usageCost(usage,rate),observedCache:usage?.cachedInputTokens===undefined?'unknown':usage.cachedInputTokens>0?'reported-hit':'reported-zero-hit'};
  await emit(row);if(condition==='warmup')primingConfirmed=!error&&correct;
 }
}

function summary(rows){
 const groups=new Map();
 for(const row of rows){const key=JSON.stringify([row.model,row.arm]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
 return [...groups.values()].map(group=>{
  const conditions={};
  for(const name of ['warmup','fresh','primed']){
   const r=group.filter(v=>v.condition===name),ok=r.filter(v=>!v.error),u=r.filter(v=>v.usage),costed=r.filter(v=>v.standardPrice);
   conditions[name]={attempts:r.length,successfulTransport:ok.length,correct:r.filter(v=>v.correct).length,primedConfirmed:name==='primed'?r.filter(v=>v.primingConfirmed).length:null,
    latencyP50Ms:median(ok.map(v=>v.latencyMs)),latencyP95Ms:quantile(ok.map(v=>v.latencyMs),.95),
    reportedRounds:Object.fromEntries(['inputTokens','outputTokens','cachedInputTokens','cacheWriteTokens'].map(k=>[k,u.filter(v=>Number.isFinite(v.usage[k])).length])),
    tokens:Object.fromEntries(['inputTokens','outputTokens','cachedInputTokens','cacheWriteTokens'].map(k=>{const known=u.filter(v=>Number.isFinite(v.usage[k]));return[k,known.length?known.reduce((s,v)=>s+v.usage[k],0):null];})),
    cache:Object.fromEntries(['reported-hit','reported-zero-hit','unknown'].map(k=>[k,r.filter(v=>v.observedCache===k).length])),
    partiallyPricedRounds:costed.length,standardPriceForReported:{minimumUSD:costed.length?costed.reduce((s,v)=>s+v.standardPrice.minimumUSD,0):null,maximumUSD:costed.length?costed.reduce((s,v)=>s+v.standardPrice.maximumUSD,0):null}};
  }
  const paired=[];
  for(const r of group.filter(v=>v.condition==='fresh'&&!v.error&&v.correct)){
   const w=group.find(v=>v.trial===r.trial&&v.condition==='primed'&&v.primingConfirmed&&v.correct&&!v.error);
   if(w)paired.push(w.latencyMs-r.latencyMs);
  }
  return {model:group[0].model,arm:group[0].arm,conditions,pairedLatencyMs:{pairs:paired.length,medianPrimedMinusFresh:median(paired)}};
 });
}

async function captureSchema(arm){
 // A real AppService negotiates its first authorized business turn using only the
 // synthetic discovery fixture. No model connection or personal credentials are used.
 const frozen=require('./cowork-tool-catalog-cases.json'),modelId='synthetic-cache-calibration';
 const source={id:'91e0a7c5-8ba0-44d6-8f76-98a324e3e45e',name:'匿名合成源',enabled:true,configVersion:1,version:1,createdAt:frozen.frozenAt,updatedAt:frozen.frozenAt,baseUrl:'https://offline.invalid/v1',protocol:'responses',models:[{id:modelId,name:modelId,supportsTools:true}],credentialConfigured:false};
 let snapshot;const fixture=fixtureAdapter('discovery-01');
 const row=await runArm({id:'discovery-01',arm,trial:0},{source,model:{sourceId:source.id,modelId},credentials:{get:()=>'',configured:()=>false}},{remaining:30},null,{pin:true,adapter:async input=>{
  if(!snapshot&&input.tools.some(t=>t.name==='workday_tasks_list')){
   const marker='Tools currently callable by this role and model:',at=input.instructions.indexOf(marker);assert.ok(at>=0,'Missing production tool catalog');
   const feedback=input.instructions.split('\n').find(line=>line.includes('WorkDay resources:'));
   snapshot={instructions:input.instructions.slice(at)+(feedback&&!input.instructions.slice(at).includes(feedback)?'\n'+feedback:''),tools:structuredClone(input.tools)};
  }
  return fixture(input);
 }});
 assert.ok(row.passed&&snapshot,'Synthetic schema capture failed');return snapshot;
}

async function main(){
 const {values:v}=parseArgs({options:{live:{type:'boolean'},offline:{type:'boolean'},models:{type:'string',default:'gpt-6.2-astra,gpt-6.2-sol'},repeats:{type:'string',default:'3'},seed:{type:'string',default:'20261207'}}});
 assert.ok(!!v.live!==!!v.offline,'Choose --live or --offline');
 const modelIds=v.models.split(',');assert.ok(modelIds.every(id=>Object.hasOwn(tariffs,id)),'Expected a WorkDay test model with a recorded public price');
 const schedule=blocks(modelIds,Number(v.repeats),Number(v.seed)),runId=randomUUID();
 const snapshots={baseline:await captureSchema('baseline'),combined:await captureSchema('combined')};
 assert.ok(snapshots.baseline.tools.length>snapshots.combined.tools.length,'Large-MCP policy ablation did not change the production tool declaration set');
 for(const s of Object.values(snapshots))assert.ok(s.tools.length>0);
 const connections=new Map();
 for(const id of modelIds)connections.set(id,v.live?await modelConnection(id):{source:{id:'synthetic',configVersion:1,baseUrl:'https://offline.invalid',protocol:'responses'},credentials:{get:()=>''}});
 const fake=async input=>({text:input.messages[0].content[0].text.includes('码甲')?'WD-CACHE-A':'WD-CACHE-B',calls:[],usage:null});
 const runner=v.live?require('../../dist/main/chat/model-adapter').runModelTurn:fake;
 console.log(JSON.stringify({type:'plan',mode:v.live?'live':'offline-fixture',runId,seed:Number(v.seed),repeats:Number(v.repeats),models:modelIds,materialHash:hash(material),materialBytes:Buffer.byteLength(material),expectedRequests:schedule.length*3,schedule,effort:'low',outputLimit:512,
  source:'Synthetic long prefix + actual post-Skill baseline/combined tool schemas. Terminal model calls only; no model-selected tools execute. No provider cache control or exact account billing.'}));
 const rows=[];
 for(const b of schedule)await runBlock(b,runId,snapshots[b.arm],connections.get(b.model),tariffs[b.model],runner,row=>{rows.push(row);console.log(JSON.stringify(row));});
 console.log(JSON.stringify({type:'summary',mode:v.live?'live':'offline-fixture',requests:rows.length,externalModelRequests:v.live?rows.length:0,groups:summary(rows)}));
 if(rows.some(r=>r.error||!r.correct))process.exitCode=1;
}
if(require.main===module)main().catch(e=>{console.error(e.code==='ERR_ASSERTION'?e.message:e.code??e.name);process.exitCode=2;});
module.exports={blocks,probeInput,runBlock,summary,usageCost};
