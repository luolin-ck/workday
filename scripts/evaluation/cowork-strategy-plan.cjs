'use strict';
const assert=require('node:assert/strict');
const {textCeiling}=require('./cowork-budget-transport.cjs');

const policies={
 baseline:{version:1,compactCatalog:false,discovery:false,feedback:false,memory:false},
 compact:{version:2,compactCatalog:true,discovery:false,feedback:false,memory:false},
 discovery:{version:2,compactCatalog:true,discovery:true,feedback:false,memory:false},
 feedback:{version:2,compactCatalog:true,discovery:false,feedback:true,memory:false},
 memory:{version:2,compactCatalog:true,discovery:false,feedback:false,memory:true},
 combined:{version:2,compactCatalog:true,discovery:true,feedback:true,memory:true},
};
function* strategyPlan(ids,models,arms,repeats,seed){
 assert.ok(Number.isSafeInteger(seed)&&seed>=0&&seed<=0xffffffff,'Seed must be an unsigned 32-bit integer');
 for(const list of [ids,models,arms])assert.ok(list.length&&new Set(list).size===list.length,'Empty or duplicate comparison item');
 assert.ok(arms.every(a=>Object.hasOwn(policies,a))&&Number.isSafeInteger(repeats)&&repeats>0,'Unknown arm or invalid repetitions');
 let state=seed;
 const rng=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296);
 const shuffle=list=>{
  const result=[...list];
  for(let i=result.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[result[i],result[j]]=[result[j],result[i]];}
  return result;
 };
 const combinations=ids.flatMap(id=>models.map(model=>({id,model,order:shuffle(arms)})));
 for(let trial=0;trial<repeats;trial++){
  for(const {id,model,order} of shuffle(combinations)){
   for(let i=0;i<order.length;i++)yield {id,model,trial,arm:order[(i+trial)%order.length],seed};
  }
 }
}
function dollarBudget(limitUSD,callLimit,tariffs,maxOutputTokens,options={}){
 assert.ok(Number.isFinite(limitUSD)&&limitUSD>0&&Number.isSafeInteger(callLimit)&&callLimit>0&&Number.isSafeInteger(maxOutputTokens)&&maxOutputTokens>0&&maxOutputTokens<=65536,'Positive dollar budget, calls and output cap required');
 const budget={spentUSD:0,heldUSD:0,calls:0,stopped:null};
 const stop=reason=>{budget.stopped=reason;throw Object.assign(Error(reason),{code:reason});};
 budget.start=(input,wire,known=new Map())=>{
  if(budget.stopped)stop(budget.stopped);
  if(budget.calls>=callLimit)stop('REQUEST_BUDGET');
  const rate=tariffs[input.route.modelId];
  if(!rate||![rate.input,rate.output].every(v=>Number.isFinite(v)&&v>=0)||!Number.isSafeInteger(rate.window)||rate.window<=0||!rate.source||!/^\d{4}-\d{2}-\d{2}$/.test(rate.asOf))stop('MISSING_VERIFIED_TARIFF');
  const rates=[rate.input,rate.cachedInput,rate.cacheWrite,rate.maxCacheWrite].filter(v=>v!==undefined);
  if(!rates.every(v=>Number.isFinite(v)&&v>=0))stop('INVALID_TARIFF');
  let inputCeiling=rate.window;
  if(options.inputCap!==undefined){
   if(typeof wire!=='string')stop('MISSING_WIRE_INPUT');
   try{inputCeiling=textCeiling(wire,input,known);}catch(error){stop(error.message);}
   if(inputCeiling>options.inputCap||inputCeiling>rate.window)stop('INPUT_CEILING');
   if(rate.shortContext&&inputCeiling>rate.shortContext)stop('SHORT_CONTEXT_CEILING');
  }
  if(rate.maxOutput&&maxOutputTokens>rate.maxOutput)stop('OUTPUT_CEILING');
  const long=rate.shortContext&&inputCeiling>rate.shortContext;
  const inputMultiplier=long?rate.longInputMultiplier:1,outputMultiplier=long?rate.longOutputMultiplier:1;
  if(!Number.isFinite(inputMultiplier)||!Number.isFinite(outputMultiplier))stop('UNVERIFIED_LONG_TARIFF');
  const reserve=(inputCeiling*Math.max(...rates)*inputMultiplier+maxOutputTokens*rate.output*outputMultiplier)/1e6;
  if(budget.spentUSD+budget.heldUSD+reserve>limitUSD+Number.EPSILON)stop('DOLLAR_BUDGET');
  budget.calls++;budget.heldUSD+=reserve;
  return {reserve,rate,inputCeiling};
 };
 budget.settle=({reserve,rate,inputCeiling},usage)=>{
  if(!usage||![usage.inputTokens,usage.outputTokens].every(v=>Number.isSafeInteger(v)&&v>=0)||usage.outputTokens>maxOutputTokens||usage.inputTokens>inputCeiling){
   budget.stopped='UNVERIFIED_USAGE';return;
  }
  const cached=usage.cachedInputTokens,write=usage.cacheWriteTokens;
  if((cached!==undefined&&(!Number.isSafeInteger(cached)||cached<0))||(write!==undefined&&(!Number.isSafeInteger(write)||write<0))||(cached??0)+(write??0)>usage.inputTokens){
   budget.stopped='UNVERIFIED_USAGE';return;
  }
  // Missing cached detail is conservatively charged at the highest declared input rate.
  const upperInput=Math.max(rate.input,rate.cachedInput??0,rate.cacheWrite??0,rate.maxCacheWrite??0);
  const long=rate.shortContext&&usage.inputTokens>rate.shortContext;
  const inputMultiplier=long?rate.longInputMultiplier:1,outputMultiplier=long?rate.longOutputMultiplier:1;
  const amount=((usage.inputTokens-(cached??0)-(write??0))*((cached===undefined||write===undefined&&rate.cacheWrite!==undefined)?upperInput:rate.input)+(cached??0)*(rate.cachedInput??upperInput)+(write??0)*(rate.maxCacheWrite??rate.cacheWrite??upperInput))*inputMultiplier/1e6+usage.outputTokens*rate.output*outputMultiplier/1e6;
  if(amount>reserve+1e-10){budget.stopped='RESERVATION_EXCEEDED';return;}
  budget.heldUSD=Math.max(0,budget.heldUSD-reserve);budget.spentUSD+=amount;
 };
 return budget;
}
// Uncapped comparisons account for observable charges, including partial usage.
function usageLedger(tariffs){
 const ledger={calls:0,spentUSD:0,heldUSD:0,unpricedRequests:0,stopped:null};
 ledger.start=input=>{ledger.calls++;return {rate:tariffs[input.route.modelId]};};
 ledger.settle=({rate},usage)=>{
  const integer=n=>Number.isSafeInteger(n)&&n>=0;
  if(!rate||!integer(usage?.inputTokens)||!integer(usage?.outputTokens)){ledger.unpricedRequests++;return;}
  const cached=usage.cachedInputTokens??0,write=usage.cacheWriteTokens??0;
  if(!integer(cached)||!integer(write)||cached+write>usage.inputTokens){ledger.unpricedRequests++;return;}
  const long=rate.shortContext&&usage.inputTokens>rate.shortContext;
  const usd=((usage.inputTokens-cached-write)*rate.input+cached*(rate.cachedInput??rate.input)+write*(rate.maxCacheWrite??rate.cacheWrite??rate.input))*(long?rate.longInputMultiplier:1)/1e6+usage.outputTokens*rate.output*(long?rate.longOutputMultiplier:1)/1e6;
  if(!Number.isFinite(usd)){ledger.unpricedRequests++;return;}
  ledger.spentUSD+=usd;
 };
 return ledger;
}
module.exports={policies,strategyPlan,dollarBudget,usageLedger};
