import {chatUserResolver} from './chat-history';
import type {Message} from './types';

// A receipt can be inserted after the answer. Never fall back past a failed
// retry or a newer question, even if an older answer is still visible.
export function referenceReply(messages:Message[],conversationId:string|null){
  if(!conversationId)return;
  const chat=messages.filter(m=>m.conversationId===conversationId);
  const reply=chat.filter(m=>m.role!=='tool').at(-1);
  if(!reply||reply.role!=='assistant'||reply.status!=='complete')return;
  const user=chat.filter(m=>m.role==='user').at(-1);
  if(user&&chatUserResolver(chat)(reply)?.id===user.id)return reply;
}

// Only match instructions in a user-submitted composer message. The payload
// after a matched instruction is literal, including any embedded commands.
export type ReferenceRequest =
  | {kind:'import'} | {kind:'reply'}
  | {kind:'compose';name?:string}
  | {kind:'create';name?:string;content:string};

function unquote(value:string){
  const pair:Record<string,string>={'「':'」','《':'》','“':'”','"':'"','【':'】'};
  return pair[value[0]]===value.at(-1)&&value.length>1?value.slice(1,-1).trim():value;
}

function create(content:string,name?:string):ReferenceRequest{
  const body=content.replace(/^\r?\n/u,'');
  return body.trim()?{kind:'create',name,content:body}:{kind:'compose',name};
}

function filePointer(value:string){
  const compact=value.replace(/\s+/gu,'');
  if(/^https?:\/\//iu.test(compact))return false;
  return /^(?:file:\/\/|~?\/|\.{1,2}\/|[a-z]:[\\/])/iu.test(compact)
    || /\.(?:md|txt)[」》”】"]?$/iu.test(compact)
    || /(?:附件|文件|文档)(?:[「《“【"].+[」》”】"])?(?:的?内容)?$/u.test(compact);
}

// Never derive a path from chat. Even a named import opens the native picker.
function isImport(text:string){
  const command=text.replace(/[。！!]$/u,'').replace(/[「《“【]我的资料[」》”】]/u,'我的资料');
  if(/^(?:从本地\s*)?导入(?:一个|一份)?(?:本地)?资料(?:文件)?(?:[：:][^\n]+\.(?:md|txt))?$/iu.test(command))return true;
  if(!command.endsWith('我的资料'))return false;
  const file=/^(?:把|将)([^\n]+?)导入(?:到|至)?我的资料$/u.exec(command);
  if(file&&filePointer(file[1]))return true;
  const clean=command.replace(/\s+/gu,'');
  return /^(?:(?:把|将)?(?:一个|一份)?(?:本地)?(?:Markdown|MD|TXT)?(?:文件|文档|资料))?导入(?:到|至)?我的资料$/iu.test(clean)
    || /^导入(?:一个|一份)?(?:本地)?(?:Markdown|MD|TXT)?(?:文件|文档|资料)(?:到|至|进)我的资料$/iu.test(clean);
}

export function referenceRequest(input:string):ReferenceRequest|null{
  const text=input.trimStart().replace(/^(?:请|麻烦)?(?:帮我|给我|替我|我想要?|我要)?\s*/u,'');
  if(isImport(text.trimEnd()))return {kind:'import'};
  // “把上一条回复保存到我的资料” or “保存到我的资料：正文”.
  const save=/^(?:(?:把|将)([^\n]+?))?(?:(?:保存到|保存至|存到|存入|添加到|加入|收录到)[「《“【]?我的资料[」》”】]?|保存为资料)(?:[ \t]*[：:\n]([\s\S]*)|[。！!]*)$/u.exec(text);
  if(save){
    if(save[2]!==undefined)return create(save[2]);
    const body=save[1]?.trim();
    if(!body)return {kind:'compose'};
    if(/^(?:上(?:一条|一段|面)|这(?:一条|条|一段|段)|刚才|刚刚|之前)(?:你)?(?:的)?(?:回答|回复|内容|消息|答案|文字|话)$/u.test(body))return {kind:'reply'};
    if(filePointer(body))return {kind:'import'};
    if(/^(?:这个|这些|它)$/u.test(body))return {kind:'compose'};
    return create(unquote(body));
  }
  const start=/^(?:在[「《“【]?我的资料[」》”】]?(?:里|中)?\s*)?(?:新建|创建|新增|添加|保存)(?:一份|一条|一个)?(?:我的)?资料(?=$|[\s，,：:「《“【"。！!])/u.exec(text);
  if(!start)return null;
  const rest=text.slice(start[0].length).replace(/^[ \t]+/u,'');
  if(/^\r?\n/u.test(rest))return create(rest);
  if(/^(?:怎么|如何|为什么|有哪些|是什么|是否|能否|可不可以|可以|需要|哪[些里个]|谁|能不能)/u.test(rest))return null;
  if(!rest||/^[。！!]+$/u.test(rest))return {kind:'compose'};
  const fields=/^[，,]?\s*(?:名称|标题|名字)(?:为|是|[：:])([^，,\n]+)[，,\n]\s*(?:内容|正文)(?:为|是|[：:])([\s\S]*)$/u.exec(rest);
  if(fields)return create(fields[2],unquote(fields[1].trim()));
  const body=/^[，,]?\s*(?:正文|内容)(?:是|为|[：:])([\s\S]*)$/u.exec(rest);
  if(body)return create(body[1]);
  const titled=/^[「《“【"]([^」》”】"\n]+)[」》”】"](?:[ \t]*(?:[，,][ \t]*)?(?:正文|内容)?(?:是|为|[：:\n])([\s\S]*))?$/u.exec(rest);
  if(titled)return create(titled[2]??'',titled[1].trim());
  if(/^[：:]/u.test(rest))return create(rest.slice(1));
  if(/^[，,]/u.test(rest))return null;
  if(/^https?:\/\/\S+$/iu.test(rest))return create(rest);
  const separator=rest.search(/[：:\n]/u);
  const content=rest.slice(separator+1);
  if(!/^https?:\/\/\S+$/iu.test(content)&&/[?？]|(?:吗|么|呢)[。！!]*\s*$/u.test(rest))return null;
  if(separator>0&&!/^(?:file|[a-z]):[\\/]/iu.test(rest))return create(content,rest.slice(0,separator).trim());
  return filePointer(rest)?{kind:'import'}:create(rest);
}
