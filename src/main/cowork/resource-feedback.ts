import {z} from 'zod';
import type {ModelResources,ResourceRound,TokenUsage} from '../../shared/types';
import type {WorkBudget,WorkUsage} from '../../shared/cowork';
import type {ModelTurnInput} from './runtime-contracts';
const price=z.number().finite().nonnegative().max(1e7);
export const modelResourcesSchema=z.object({
 contextWindow:z.number().int().positive().max(1e9).optional(),
 rates:z.object({currency:z.literal('USD'),asOf:z.string().datetime({offset:true}),input:price,output:price,cachedInput:price.optional(),cacheWrite:price.optional()}).strict().optional(),
}).strict();

/** Accept an explicit unit and currency. Gateways with opaque billing stay unknown. */
export function catalogResources(value:unknown):ModelResources|undefined {
 if(!value||typeof value!=='object')return;
 const entry=value as Record<string,unknown>;
 const window=z.number().int().positive().max(1e9).safeParse(entry.context_window??entry.context_length);
 const rate=z.object({currency:z.literal('USD'),unit:z.literal('per_million_tokens'),asOf:z.string().datetime({offset:true}),input:price,output:price,cachedInput:price.optional(),cacheWrite:price.optional()}).strict().safeParse(entry.pricing);
 if(!window.success&&!rate.success)return;
 const rates=rate.success?rate.data:undefined;
 return {...(window.success?{contextWindow:window.data}:{}),...(rates?{rates:{currency:rates.currency,asOf:rates.asOf,input:rates.input,output:rates.output,cachedInput:rates.cachedInput,cacheWrite:rates.cacheWrite}}:{})};
}

export function estimateCost(usage:TokenUsage|undefined,rates:ModelResources['rates']):Pick<ResourceRound,'estimatedUSD'|'costCoverage'> {
 if(!usage||!rates)return {costCoverage:'unknown'};
 let cost=0,parts=0,partial=false;
 const add=(tokens:number|undefined,rate:number|undefined)=>{
  if(tokens===undefined||rate===undefined){if(tokens!==0)partial=true;return;}
  cost+=tokens*rate/1e6;parts++;
 };
 const input=usage.inputTokens,hit=usage.cachedInputTokens,write=usage.cacheWriteTokens;
 // Cached reads/writes are subsets of total input under this normalized tariff.
 if(input!==undefined && (hit??0)+(write??0)>input)return {costCoverage:'unknown'};
 if(hit===undefined&&rates.cachedInput!==undefined || write===undefined&&rates.cacheWrite!==undefined)partial=true;
 add(input===undefined?undefined:input-(hit??0)-(write??0),rates.input);
 if(hit!==undefined)add(hit,rates.cachedInput);
 if(write!==undefined)add(write,rates.cacheWrite);
 add(usage.outputTokens,rates.output);
 return parts?{estimatedUSD:cost,costCoverage:partial?'partial':'reported'}:{costCoverage:'unknown'};
}

function estimateInput(input:ModelTurnInput) {
 let opaque=false;
 const normalized=JSON.stringify([input.instructions,input.nativeHistory,input.tools.map(({name,description,parameters})=>({name,description,parameters}))],(key,value)=>{
  if(key==='encrypted_content'||typeof value==='string'&&value.startsWith('data:image/')){opaque=true;return undefined;}
  return value;
 });
 return opaque?undefined:Math.ceil(Buffer.byteLength(normalized)/4);
}

export function prepareResourceRound(input:ModelTurnInput,resources:ModelResources|undefined,prior:readonly ResourceRound[],budget:WorkBudget,usage:WorkUsage,deadline:number,discoveryCalls:number) {
 const last=[...prior].reverse().find(r=>r.sourceId===input.route.sourceId&&r.sourceVersion===input.route.sourceVersion&&r.modelId===input.route.modelId);
 const rough=estimateInput(input);
 const round:ResourceRound={sourceId:input.route.sourceId,sourceVersion:input.route.sourceVersion,modelId:input.route.modelId,
  modelCalls:usage.modelCalls,toolCalls:usage.toolCalls,remainingMs:Math.max(0,deadline-Date.now()),discoveryCalls,schemaCount:input.tools.length,costCoverage:'unknown',
  ...(rough!==undefined?{estimatedInputTokens:rough}:{}),...(resources?.contextWindow?{contextWindow:resources.contextWindow}:{}),
  ...(last?.reportedUsage?.inputTokens!==undefined?{previousInputTokens:last.reportedUsage.inputTokens}:{}),...(resources?.rates?{priceDate:resources.rates.asOf}:{})};
 const known=prior.filter(r=>r.estimatedUSD!==undefined);
 const estimated=known.reduce((total,r)=>total+r.estimatedUSD!,0);
 const cost=known.length?'USD '+estimated.toFixed(6)+' ('+(known.length===prior.length&&known.every(r=>r.costCoverage==='reported')?'reported-usage estimate':'partial estimate')+')':'unknown';
 const line='WorkDay resources: previous input='+String(round.previousInputTokens??'unknown')+' reported tokens; current input≈'+String(rough??'unknown')+' tokens (UTF-8 bytes/4 estimate); window='+String(round.contextWindow??'unknown')+' tokens; model calls='+usage.modelCalls+'/'+budget.maxModelCalls+'; tool calls='+usage.toolCalls+'/'+budget.maxToolCalls+'; remaining='+Math.ceil(round.remainingMs/1000)+'s; cumulative cost='+cost+'.';
 return {round,line};
}
