import {createHmac, randomUUID} from 'node:crypto';
import type {CodexInput} from './codex-app-server';
import {requireThat} from '../validation';
import {WORKDAY_TOOL} from './codex-app-server-policy';

const START='workday.input.v1 ';
const END='workday.input.end ';
type Item=Record<string,any>;

/** The CLI gives both genuine inputs and its environment notices the user role.
 * Signed, separate text parts survive thread resume without rewriting user text or image data. */
export function prepareWorkDayInput(binding:string, input:CodexInput[]) {
  const token=(nonce:string)=>nonce+'.'+createHmac('sha256',binding).update(nonce).digest('base64url');
  const current=token(randomUUID());
  const marked:CodexInput[]=[{type:'text',text:START+current},...input,{type:'text',text:END+current}];

  function select(items:Item[]) {
    const kept:Item[]=[], calls=new Set<string>();
    let foundCurrent=false;
    for(const item of items){
      if(item.type==='message' && item.role==='user'){
        const parts=item.content;
        if(!Array.isArray(parts))continue;
        const first=parts.findIndex(p=>p?.type==='input_text' && typeof p.text==='string' && p.text.startsWith(START));
        if(first<0)continue;
        const signature=parts[first].text.slice(START.length);
        const nonce=signature.slice(0,36);
        if(!/^[\da-f-]{36}$/i.test(nonce) || signature!==token(nonce))continue;
        const last=parts.map(p=>p?.type==='input_text'?p.text:null).lastIndexOf(END+signature);
        requireThat(last>first,'Codex 对话中的用户输入不完整，请重新发送','REMOTE');
        if(signature===current)foundCurrent=true;
        // Reuse current WorkDay inputs verbatim. Past turns retain their native text/image parts.
        const content=signature===current?input.map(p=>p.type==='text'?{type:'input_text',text:p.text}:{type:'input_image',image_url:p.url}):parts.slice(first+1,last);
        kept.push({type:'message',role:'user',content});
      }else if((item.type==='message' && item.role==='assistant') || item.type==='reasoning' || item.type==='compaction'){
        kept.push(item);
      }else if(item.type==='function_call' && item.name===WORKDAY_TOOL && !item.namespace){
        calls.add(item.call_id);kept.push(item);
      }else if(item.type==='function_call_output' && calls.has(item.call_id)){
        kept.push(item);
      }
    }
    requireThat(foundCurrent,'Codex 对话缺少本轮 WorkDay 输入，请重新发送','REMOTE');
    return kept;
  }
  return {marked,select};
}
