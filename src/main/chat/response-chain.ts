import {createHash} from 'node:crypto';
import type {ModelTurnInput,ModelTurnRunner,NativeItem,ResponseFallback} from '../cowork/runtime-contracts';

export interface ResponseLink {
 responseId:string; count:number; digest:string;
}

function digest(input:ModelTurnInput,items:NativeItem[]){
 return createHash('sha256').update(JSON.stringify([input.route,items])).digest('hex');
}

export class ResponseChains {
 // Retry capability detection after a source edit or on the next app launch.
 private readonly fallback=new Map<string,ResponseFallback>();

 async run(request:{responseLink?:ResponseLink},previous:ResponseLink|undefined,input:ModelTurnInput,run:ModelTurnRunner){
  const old=request.responseLink??previous;
  delete request.responseLink;
  const {sourceId,sourceVersion,modelId}=input.route;
  const key=JSON.stringify([sourceId,sourceVersion,modelId]);
  const mode=this.fallback.get(key);
  if(mode)return run(mode==='omit-store'?{...input,omitResponseStore:true}:input);

  // Share an ID only for the exact local prefix. Trimming history or removing
  // one-turn files must also break the link to the original remote context.
  const items=input.nativeHistory;
  const matches=old&&old.count>0&&old.count<items.length&&old.digest===digest(input,items.slice(0,old.count));
  const result=await run({...input,responseChain:{
   ...(matches?{previousResponseId:old.responseId,appendFrom:old.count}:{}),
   onUnsupported:reason=>{this.fallback.set(key,reason);}
  }});
  if(result.responseId&&!input.signal.aborted&&!this.fallback.has(key)){
   const history=[...items,...result.nativeOutput];
   request.responseLink={responseId:result.responseId,count:history.length,digest:digest(input,history)};
  }
  return result;
 }
}
