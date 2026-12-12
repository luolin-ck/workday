'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {parseArgs}=require('node:util');
const {Settings}=require('luxon');
const {runArm,modelConnection,strategyPlan,dollarBudget}=require('./cowork-tool-catalog-live.cjs');
const {policies,usageLedger}=require('./cowork-strategy-plan.cjs');
const extra=require('./cowork-strategy-cases.cjs');
const frozen=require('./cowork-tool-catalog-cases.json');
const {fixtureAdapter,offlineConnection}=require('./cowork-strategy-offline.cjs');
const validTariff=rate=>rate&&rate.currency==='USD'&&rate.tier==='Standard'&&typeof rate.source==='string'&&rate.source.length>0&&/^\d{4}-\d{2}-\d{2}$/.test(rate.asOf)&&['window','input','output'].every(k=>Number.isFinite(rate[k])&&rate[k]>=0)&&rate.window>0;
async function main(){
 const {values:v}=parseArgs({options:{'no-budget-limit':{type:'boolean'},live:{type:'boolean'},offline:{type:'boolean'},models:{type:'string'},arms:{type:'string',default:'baseline,compact,discovery,feedback,memory,combined'},cases:{type:'string',default:extra.ids.join(',')},repeats:{type:'string',default:'3'},seed:{type:'string',default:'20261207'},'max-usd':{type:'string'},'max-calls':{type:'string'},tariffs:{type:'string'},'max-output':{type:'string',default:'2048'},'input-cap':{type:'string',default:'96000'},'full-window':{type:'boolean'},effort:{type:'string',default:'low'},'review-dir':{type:'string'}}});
 assert.ok(!!v.live!==!!v.offline,'Choose --offline or --live');
 const all=[...frozen.cases,...extra.cases].map(x=>x.id),ids=v.cases==='all'?all:v.cases.split(','),arms=v.arms.split(',');
 assert.ok(ids.every(x=>(v.offline?extra.ids:all).includes(x))&&arms.every(x=>Object.hasOwn(policies,x)),'Unknown case or arm');
 const models=(v.models??(v.offline?'synthetic-a,synthetic-b':'')).split(',').filter(Boolean);
 assert.ok(models.length>0,'Explicit --models required');
 const uncapped=v['no-budget-limit'];
 assert.ok(!uncapped||(!v['max-usd']&&!v['max-calls']),'Remove --max-calls and --max-usd when using --no-budget-limit');
 const repeats=Number(v.repeats),seed=Number(v.seed),maxOutput=Number(v['max-output']),callLimit=uncapped?Infinity:Number(v['max-calls']??(v.offline?'10000':'0'));
 assert.ok((uncapped||Number.isSafeInteger(callLimit)&&callLimit>0)&&['low','medium','high'].includes(v.effort),'Explicit --max-calls and valid --effort required');
 const plan=[...strategyPlan(ids,models,arms,repeats,seed)],connections=new Map();
 const tariffs=v.live?JSON.parse(await fs.readFile(v.tariffs?path.resolve(v.tariffs):path.join(__dirname,'cowork-openai-standard-2026-12-07.json'),'utf8')):{};
 const inputCap=Number(v['input-cap']);
 assert.ok(Number.isSafeInteger(inputCap)&&inputCap>0,'Positive serialized token ceiling required');
 if(v.live)assert.ok((uncapped||v['max-usd'])&&models.every(m=>validTariff(tariffs[m])),'Supply --max-usd and --tariffs with approved model window, USD prices per million, source and date');
 const dollars=v.live&&uncapped?usageLedger(tariffs):v.live?dollarBudget(Number(v['max-usd']),callLimit,tariffs,maxOutput,v['full-window']?{}:{inputCap}):undefined;
 const budget={remaining:callLimit};let used=0,stopReason=null;
 for(const id of models){
  if(v.live){connections.set(id,await modelConnection(id));continue;}
  connections.set(id,offlineConnection(id));
 }
 const packet=v['review-dir']?await require('./cowork-blind-packet.cjs').openBlindPacket(v['review-dir']):undefined;
 Settings.defaultZone=frozen.timezone;Settings.now=()=>Date.now();
 console.log(JSON.stringify({type:'plan',mode:v.offline?'offline-fixture':'live',cases:ids,models,arms,seed,repeats,effort:v.effort,maxOutput,inputCap:uncapped||v['full-window']?null:inputCap,calls:callLimit,limitUSD:v['max-usd']?Number(v['max-usd']):null,tariffs:v.live?Object.fromEntries(models.map(m=>[m,Object.fromEntries(['input','output','cachedInput','cacheWrite','maxCacheWrite','window','contextWindow','maxOutput','shortContext','longInputMultiplier','longOutputMultiplier','currency','tier','asOf','source'].filter(k=>tariffs[m][k]!==undefined).map(k=>[k,tariffs[m][k]]))])):undefined,comparisonCount:plan.length}));
 for(const job of plan){
  if(!budget.remaining||dollars?.stopped){process.exitCode=2;break;}
  const spentBefore=dollars?.spentUSD??0,unpricedBefore=dollars?.unpricedRequests??0;
  const row=await runArm(job,connections.get(job.model),budget,packet,{pin:true,adapter:v.offline?fixtureAdapter(job.id):undefined,maxOutput,effort:v.effort,dollars});
  used+=row.requests;
  const tariff=tariffs[job.model],covered=['inputTokens','outputTokens',...(tariff?.cachedInput!==undefined?['cachedInputTokens']:[]),...(tariff?.cacheWrite!==undefined?['cacheWriteTokens']:[])].every(field=>row.reportedRounds?.[field]===row.requests);
  const missed=(dollars?.unpricedRequests??0)-unpricedBefore,host=row.status==='host-only';
  const estimated=host?0:dollars&&row.requests>missed&&(!dollars.heldUSD||dollars.spentUSD>spentBefore)?dollars.spentUSD-spentBefore:null;
  console.log(JSON.stringify({type:'result',...row,estimatedUSDPerAttempt:estimated,completePrices:host||!!dollars&&!dollars.heldUSD&&covered&&!missed,unpricedRequests:uncapped&&dollars?missed:undefined,estimatedUSDToDate:dollars?.spentUSD,reservedUSD:dollars?.heldUSD}));
  if(!row.passed||row.strategyExercised===false)process.exitCode=1;
  if(dollars?.stopped){process.exitCode=2;break;}
  if(uncapped?require('./cowork-strategy-matrix.cjs').infraStop(row):row.status==='error'){stopReason=row.failure;process.exitCode=2;break;}
 }
 console.log(JSON.stringify({type:'budget',mode:v.offline?'offline-fixture':'live',modelRequests:used,externalModelRequests:v.offline?0:dollars.calls,estimatedUSD:dollars?.spentUSD??null,outstandingUSD:dollars?.heldUSD??null,stopped:dollars?.stopped??stopReason}));
}
if(require.main===module)main().catch(error=>{console.error(error.code==='ERR_ASSERTION'?error.message:error.code??error.name);process.exitCode=2;});
