'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const {createHash}=require('node:crypto');
const digest=item=>createHash('sha256').update(JSON.stringify([item.id,item.encrypted_content??null])).digest('hex');

/** This hook is confined to the dedicated Node evaluation process. It never logs request bodies or headers. */
function installBudgetTransport(){
 const original=globalThis.fetch,active=new AsyncLocalStorage();
 globalThis.fetch=async(url,init)=>{
  const slot=active.getStore();
  if(!slot||String(url)!==slot.url||init?.method!=='POST'||typeof init.body!=='string'||slot.sent)throw Error('Unexpected evaluation network operation');
  const body=JSON.parse(init.body);body.service_tier='default';
  const serialized=JSON.stringify(body);
  slot.send(serialized);slot.sent=true;return original(url,{...init,body:serialized});
 };
 return {run:(url,send,fn)=>active.run({url,send,sent:false},fn),restore:()=>{globalThis.fetch=original;}};
}
function trustedReasoning(outputs,tokens,known){
 if(!Number.isSafeInteger(tokens)||tokens<0)return;
 for(const item of outputs??[])if(item.type==='reasoning')known.set(digest(item),tokens);
}
function textCeiling(serialized,input,known){
 const body=JSON.parse(serialized),native=body.input??body.messages;
 if(body.model!==input.route.modelId||!Array.isArray(native)||body.previous_response_id||body.conversation)throw Error('UNBOUNDED_MODEL_INPUT');
 let opaqueBudget=0;
 for(const item of native){
  if(!item||typeof item!=='object')throw Error('UNBOUNDED_MODEL_INPUT');
  if(item.type==='reasoning'){
   const bound=known.get(digest(item));if(bound===undefined)throw Error('UNVERIFIED_REASONING_ITEM');opaqueBudget+=bound;continue;
  }
  if(item.type&&!['message','function_call','function_call_output'].includes(item.type))throw Error('UNBOUNDED_MODEL_INPUT');
  if(Array.isArray(item.content)&&!item.content.every(part=>['text','input_text','output_text','refusal'].includes(part?.type)))throw Error('UNBOUNDED_MODEL_INPUT');
  if(item.image_url||item.file_id||item.encrypted_content||(!item.role&&!item.type))throw Error('UNBOUNDED_MODEL_INPUT');
 }
 // Byte-level text tokenizers cannot emit more nonempty byte tokens than bytes.
 // Reserve surplus for native-item/schema boundaries and provider framing.
 return Buffer.byteLength(serialized)+4096+256*(native.length+(body.tools?.length??0))+opaqueBudget;
}
module.exports={installBudgetTransport,textCeiling,trustedReasoning};
