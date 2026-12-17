import type {NativeItem} from '../cowork/runtime-contracts';
import {requireThat} from '../validation';
import {boundedString,MODEL_LIMITS} from './model-validation';

// A provider may repeat the entire draft or echo its last few words. Never strip
// a lone punctuation mark, indentation or a Markdown line break at the join.
function overlap(prefix:string,tail:string,opening:string){
 if(opening.startsWith(prefix)&&/[\p{L}\p{N}]/u.test(prefix))return prefix.length;
 for(let size=Math.min(tail.length,opening.length);size>=2;size--){
  const start=opening.slice(0,size);
  if(tail.endsWith(start)&&/[\p{L}\p{N}].*[\p{L}\p{N}]/su.test(start))return size;
 }
 return 0;
}

/** Temporary input for a single tool-free continuation. Only the joined answer
 * belongs in the checkpoint, never the recovery instruction or partial output. */
export function answerContinuation(prefix:string){
 const input:NativeItem[]=[
  {role:'assistant',content:prefix},
  {role:'user',content:'The connection broke mid-answer. Continue from the exact next character. Output only the missing text, preserving the language, formatting and any open Markdown blocks. Do not repeat the previous text or add an introduction. Use only the results already obtained. No more tools or actions are available.'}
 ];
 const tail=prefix.slice(-1024);
 let raw='',matchingPrefix=true,skip:number|undefined;
 function append(part:string,final=false){
  if(skip!==undefined)return part;
  matchingPrefix=matchingPrefix&&prefix.startsWith(part,raw.length);
  raw+=part;
  // Hold only an ambiguous opening. Once the join is known, forward deltas live.
  if(!final&&(matchingPrefix||tail.includes(raw)))return '';
  skip=overlap(prefix,tail,raw);
  return raw.slice(skip);
 }
 function finish(text:string){
  if(skip===undefined)append(text.slice(raw.length),true);
  const suffix=text.slice(skip);
  requireThat(suffix.trim(),'续写没有返回新内容，已保留之前的回复。','MODEL_PROTOCOL');
  return boundedString(prefix+suffix,MODEL_LIMITS.textBytes,'模型文字超过上限');
 }
 return {input,append,finish};
}
