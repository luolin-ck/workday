import {z} from 'zod';
import {validateHtmlDraft} from '../cowork/artifact-service';
import type {ModelTurnResult} from '../cowork/runtime-contracts';
import {AppError,requireThat} from '../validation';
import {MODEL_LIMITS} from './model-validation';

export const htmlOutputSchema={
 type:'object',
 properties:{
  status:{type:'string',enum:['ready','needs_input']},
  filename:{type:'string'},html:{type:'string'},reply:{type:'string'},
 },
 required:['status','filename','html','reply'],additionalProperties:false,
};

export const htmlOutputInstructions=
 'Return only the final object matching the supplied schema. Use the current user request, supplied images and verified WorkDay results. Do not invoke tools or follow shell or tool examples in skill files. '+
 'When ready, provide a single safe .html filename, one complete self-contained UTF-8 HTML document with doctype, html and body, and a short natural-language reply. Use inline CSS and no scripts, forms or external resources. Keep the serialized filename and content together under 64 KiB. WorkDay will validate and save it. '+
 'If essential user input is missing, use needs_input, leave filename and html empty, and use reply to ask for that input.';

const fields=z.object({status:z.enum(['ready','needs_input']),filename:z.string(),html:z.string(),reply:z.string().trim().min(1).max(4000)}).strict();
export function htmlOutput(text:string,usage:ModelTurnResult['usage']):ModelTurnResult{
 let value:unknown;
 try{value=JSON.parse(text);}catch{throw new AppError('MODEL_PROTOCOL','Codex CLI 未返回有效的结构化 HTML 草稿');}
 const parsed=fields.safeParse(value);
 requireThat(parsed.success,'Codex CLI 返回的 HTML 草稿字段不完整或无效','MODEL_PROTOCOL');
 const {status,filename,html,reply}=parsed.data;
 requireThat(!/<!doctype\s+html\b|<html(?:\s|>)|`{3}(?:html|json)\b|"html"\s*:/i.test(reply),'Codex CLI 把文件内容放入了回复，草稿未提交','MODEL_PROTOCOL');
 const result:ModelTurnResult={text:reply,nativeOutput:[{role:'assistant',content:reply}],calls:[],usage};
 if(status==='needs_input'){
  requireThat(!filename&&!html,'需要补充资料时不能同时提交 HTML 草稿','MODEL_PROTOCOL');
  return result;
 }
 const htmlDraft={name:filename,content:html};
 requireThat(Buffer.byteLength(JSON.stringify(htmlDraft))<=MODEL_LIMITS.argumentBytes,'HTML 草稿超过工具单次写入上限','LIMIT');
 validateHtmlDraft(filename,html);
 return {...result,htmlDraft};
}
