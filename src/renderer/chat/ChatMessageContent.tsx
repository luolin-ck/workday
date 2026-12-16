import {ActionIcon,Modal,Tooltip,UnstyledButton} from '@mantine/core';
import {Fragment,useEffect,useState} from 'react';
import Markdown,{defaultUrlTransform} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {MediaArtifact,Message,TokenUsage} from '../../shared/types';
import {COMFY_MODEL} from '../../shared/comfy';
import {messageModel} from '../../shared/chat-history';
import type {WorkArtifact} from '../../shared/cowork';
import {Icon} from '../shared/icons';
import {Hint,ModalFooter,stamp,useApp} from '../shared/ui';
import {FileLabel,MessageArtifacts,sizeLabel,useOutputPreview} from './MessageArtifacts';

export function messageRole(message:Message){return message.role==='user'?'你':message.role==='tool'?(message.toolCalls?.length&&message.toolCalls.every(t=>t.kind==='project')?'项目查询':'MCP 工具'):'WorkDay AI';}

type DetailRow={label:string;value:string;note?:string;section?:boolean;secondary?:boolean;cache?:boolean};
const tokenValue=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
function durationLabel(ms:number|undefined){
 if(!tokenValue(ms))return '未记录';
 if(ms<1000)return `${(ms/1000).toLocaleString('zh-CN',{maximumFractionDigits:3})} 秒`;
 const seconds=Math.floor(ms/1000),hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60);
 return [hours?`${hours} 小时`:'',minutes?`${minutes} 分`:'',`${seconds%60} 秒`].filter(Boolean).join(' ');
}
export function messageDetailRows(message:Message,model:string):DetailRow[]{
 if(message.role!=='assistant')return [{label:'发送者',value:messageRole(message)},{label:'时间',value:stamp(message.createdAt)},...(model?[{label:'模型',value:model,secondary:true}]:[])];
 const metrics=message.metrics,running=message.status==='running';
 const rows:DetailRow[]=[
  {label:'状态',value:message.status==='waiting_user'?'等待回答':metrics?.interrupted?'已中断':({complete:'成功',failed:'失败',cancelled:'已停止',running:'生成中'})[message.status]},
  {label:'完成时间',value:message.status==='waiting_user'?'尚未结束':metrics?.completedAt?stamp(metrics.completedAt):running?'尚未结束':'未记录'},
  {label:'耗时',value:running?'计时中':durationLabel(metrics?.durationMs)},
 ];
 if(messageModel(message)?.sourceId===COMFY_MODEL.sourceId){
  rows.push({label:'工作流',value:model||'ComfyUI',section:true,secondary:true});
  return rows;
 }
 const fields:{key:keyof TokenUsage;label:string;optional?:boolean;cache?:boolean;section?:boolean}[]=[
  {key:'totalTokens',label:'总 Token',section:true},{key:'inputTokens',label:'输入'},{key:'outputTokens',label:'输出'},
  {key:'cachedInputTokens',label:'缓存命中',optional:true,cache:true},{key:'cacheWriteTokens',label:'缓存写入',optional:true,cache:true},
 ];
 for(const field of fields){
  const value=metrics?.usage?.[field.key],reported=metrics?.reportedRounds?.[field.key];
  if(field.optional&&!tokenValue(value))continue;
  const partial=!!metrics&&(metrics.interrupted||!metrics.rounds||metrics.completedRounds<metrics.rounds||!tokenValue(reported)||reported<metrics.rounds);
  rows.push({label:field.label,value:tokenValue(value)?value.toLocaleString('en-US'):running?'统计中':!metrics?'未记录':'未提供',...(tokenValue(value)&&(running||partial)?{note:running?'统计中':'部分统计'}:{}),section:field.section,cache:field.cache});
 }
 const rounds=metrics?.resourceRounds,last=rounds?.at(-1);
 if(last&&rounds){
  const priced=rounds.filter(round=>round.estimatedUSD!==undefined);
  const estimate=priced.reduce((total,round)=>total+round.estimatedUSD!,0);
  rows.push({label:'本轮上下文',value:(last.estimatedInputTokens===undefined?'未知':'约 '+last.estimatedInputTokens.toLocaleString('zh-CN'))+' / '+(last.contextWindow?.toLocaleString('zh-CN')??'未知')+' Token',section:true},
   {label:'工具发现',value:last.discoveryCalls+' 次 · 本轮 '+last.schemaCount+' 项可调用'},
   {label:'预估费用',value:priced.length?'USD '+Number(estimate.toFixed(6)):'未知',note:priced.length?((priced.length===rounds.length&&priced.every(r=>r.costCoverage==='reported'))?'按已报用量':'部分统计'):undefined});
  for(const round of [...new Map(rounds.filter(r=>r.priceDate).map(r=>[JSON.stringify([r.sourceId,r.sourceVersion,r.modelId,r.priceDate]),r])).values()]){
   rows.push({label:'费率 '+round.modelId+' · '+round.sourceId.slice(0,8)+' v'+round.sourceVersion,value:'USD · '+round.priceDate!.slice(0,10),secondary:true});
  }
 }
 if(model)rows.push({label:'模型',value:model,section:true,secondary:true});
 return rows;
}
function MessageDetails({message,model}:{message:Message;model:string}){
 return <dl className="message-metrics">{messageDetailRows(message,model).map(row=><Fragment key={row.label}>
  <dt className={row.section?'message-metrics-section':undefined}>{row.label}</dt>
  <dd className={[row.section?'message-metrics-section':'',row.secondary?'message-metrics-secondary':'',row.cache?'message-metrics-cache':''].filter(Boolean).join(' ')}><span>{row.value}</span>{row.note&&<small>{row.note}</small>}</dd>
 </Fragment>)}</dl>;
}

// Only a deliberate click hands a link to the desktop host. Images and embedded HTML stay inert.
function browserLink(value?:string):value is string {
 if(!value||/[\u0000-\u001f\\]/.test(value)||/^(?:#|\?|\/\/)/.test(value))return false;
 if(!/^[a-z][a-z\d+.-]*:/i.test(value))return true;
 try {
  const url=new URL(value);
  return ['https:','http:','file:'].includes(url.protocol)&&!url.username&&!url.password;
 }catch{return false;}
}
function matchesDeliveredImage(src: unknown, media?: MediaArtifact[]) {
 if (typeof src!=='string' || !media?.length || src.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(src) && !/^file:\/\/\//i.test(src)) return false;
 const path=src.replace(/^file:\/\//i,'').replace(/^\.\//,'').split(/[?#]/,1)[0];
 return media.some(item=>path===item.name || path===item.relativePath || path.startsWith('/') && path.endsWith('/'+item.relativePath));
}
// Resolve IDs from this reply's own metadata. Never guess a revision from a duplicate name.
export function replyFileForLink(href:string,files?:readonly WorkArtifact[]) {
 if(!files?.length || /^(?:\/|[a-z][a-z\d+.-]*:)/i.test(href))return;
 let path:string;
 try {path=decodeURIComponent(href.split(/[?#]/,1)[0]).replace(/^\.\//,'');}
 catch {return;}
 const exact=files.find(file=>file.relativePath===path);
 if(exact || path.includes('/'))return exact;
 const named=files.filter(file=>file.name===path);
 return named.length===1 ? named[0] : undefined;
}
export function MessageBody({message,streaming=false,artifacts,archived}:{
 message:Pick<Message,'role'|'content'|'media'>;streaming?:boolean;artifacts?:WorkArtifact[];archived?:boolean;
}){
 const {openBrowser:open,openFile,preview}=useOutputPreview(archived);
 if(!message.content)return null;
 function destination(href:string) {
  const file=message.role==='assistant' ? replyFileForLink(href,artifacts) : undefined;
  if(!file)return open ? {title:href,onClick:()=>open({kind:'link',url:href})} : undefined;
  const hash=href.indexOf('#');
  const fragment=hash<0 ? undefined : href.slice(hash);
  return {title:file.name,file,onClick:()=>openFile(file,{fragment})};
 }
 function link(href:string,children:React.ReactNode){
  const target=browserLink(href) ? destination(href) : undefined;
  return target
   ? <Hint label={target.title}><button type="button" className="message-markdown-link" onClick={target.onClick}>{children}</button></Hint>
   : <Hint label={href||'链接地址不可用'}><span className="message-markdown-link" tabIndex={0}>{children}</span></Hint>;
 }
 return message.role==='assistant'?<div className="message-content message-markdown" data-streaming={streaming || undefined}><Markdown remarkPlugins={[remarkGfm]} skipHtml
 urlTransform={(url,key)=>key==='href'&&browserLink(url)||key==='src'&&matchesDeliveredImage(url,message.media)?url:defaultUrlTransform(url)} components={{
  a:({children,href})=>link(href??'',children),
  p:({node,children})=>{
   const only=node?.children.length===1?node.children[0]:undefined;
   if(only?.type==='element'&&only.tagName==='img'&&matchesDeliveredImage(only.properties.src,message.media))return null;
   const url=only?.type==='element'&&only.tagName==='a'?only.properties.href:null;
   if(typeof url!=='string'||!browserLink(url)||only?.type!=='element'||only.children[0]?.type!=='text'||only.children.length!==1)return <p>{children}</p>;
   const target=destination(url);
   if(!target)return <p>{children}</p>;
   const web=/^https?:|\.html?(?:[#?]|$)/i.test(url);
   return <button type="button" className="message-resource-card message-file-card" aria-label={only.children[0].value} title={target.title} onClick={target.onClick}>
    <FileLabel icon={target.file?.mime==='text/html'?'file-code':web?'globe':'file'} label={only.children[0].value} detail={target.file?.name??(web?'网站':'文件')}/>
   </button>;
  },
  pre:({node,children})=>{
   const code=node?.children[0];
   const language=code?.type==='element' ? /^language-([\w.+#-]{1,32})$/.exec(String(code.properties.className))?.[1] : undefined;
   return <div className="message-code-block" data-language={language}>
    <pre role="region" aria-label={language?language+' 代码':'代码'}>{children}</pre>
   </div>;
  },
  img:({alt,src})=>matchesDeliveredImage(src,message.media)?null:<span className="message-image-reference">[图片{alt?`：${alt}`:''}]</span>,
  table:({children})=><div className="message-table-scroll" tabIndex={0} role="region" aria-label="表格"><table>{children}</table></div>,
 }}>{message.content}</Markdown>{preview}</div>:<div className="message-content">{open?message.content.split(/((?:https?:\/\/|file:\/\/\/)[^\s<>"，。！？、）]+[^\s<>"，。！？、）.,;!?)])/gi).map((part,i)=><Fragment key={i}>{i%2&&browserLink(part)?link(part,part):part}</Fragment>):message.content}</div>;
}

export type MessageRetryAction={onRetry:()=>void;label:string;disabledReason?:string};
export function MessageActions({message,model,retry,artifacts,archived}:{message:Message;model:string;retry?:MessageRetryAction;artifacts?:WorkArtifact[];archived?:boolean}){
 const [copied,setCopied]=useState(''),[details,setDetails]=useState(false);
 useEffect(()=>{setCopied('');setDetails(false);},[message.id]);
 useEffect(()=>{if(!copied)return;const timer=setTimeout(()=>setCopied(''),2500);return()=>clearTimeout(timer);},[copied]);
 async function copy(){try{await navigator.clipboard.writeText(message.content);setCopied('已复制');}catch{setCopied('复制失败，请重试');}}
 return <>
  {(!!message.media?.length||!!artifacts?.length)&&<MessageArtifacts message={message} artifacts={artifacts} archived={archived}/>}
  <div className="message-actions">
  {message.content&&<Hint label={copied==='已复制'?'已复制':'复制消息'}><ActionIcon type="button" variant="subtle" className="message-action" size="var(--size-messageAction)" aria-label="复制消息" onClick={()=>void copy()}><Icon name={copied==='已复制'?'check':'copy'} size="sm"/></ActionIcon></Hint>}
  {retry&&<Hint label={retry.disabledReason??retry.label}><span className="hint-target" tabIndex={retry.disabledReason?0:undefined} aria-label={retry.disabledReason}><ActionIcon type="button" variant="subtle" className="message-action" size="var(--size-messageAction)" aria-label={retry.label} disabled={!!retry.disabledReason} onClick={retry.onRetry}><Icon name="refresh-cw" size="sm"/></ActionIcon></span></Hint>}
  <Tooltip label={<MessageDetails message={message} model={model}/>} disabled={details} classNames={{tooltip:'message-info-popover'}} multiline maw="calc(100vw - var(--space-24))" events={{hover:true,focus:true,touch:false}}><ActionIcon type="button" variant="subtle" className="message-action" size="var(--size-messageAction)" aria-label="消息详情" onClick={()=>setDetails(true)}><Icon name="usage" size="md"/></ActionIcon></Tooltip>
  {copied&&<span className="message-copy-feedback" role="status">{copied}</span>}
  <Modal opened={details} onClose={()=>setDetails(false)} centered title="消息详情" size="var(--size-messageInfo)"
    classNames={{content:'modal message-info-dialog',header:'modal-header message-info-dialog-header',body:'modal-container',close:'message-info-dialog-close'}}>
    <div className="modal-body"><MessageDetails message={message} model={model}/></div>
    <ModalFooter onClose={()=>setDetails(false)}/>
  </Modal>
 </div></>;
}

type SentAttachment={name:string;mime:string;size:number};
// Uploaded source files and documents share a text/plain snapshot. Only the display label uses the extension.
function sentFileType({name,mime}:SentAttachment) {
 if(mime==='application/pdf')return 'PDF';
 if(mime==='image/png')return 'PNG';
 if(mime==='image/jpeg')return 'JPEG';
 const extension=/^.+\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toUpperCase();
 if(!extension||extension==='TXT')return '文本';
 return extension==='MD'||extension==='MARKDOWN'?'Markdown':extension;
}
export function SentAttachments({message}:{message:Message}){
 const {call,openBrowser}=useApp();
 const attachments:SentAttachment[]=Array.isArray((message.snapshot as any)?.attachments)?(message.snapshot as any).attachments:[];
 const key=message.conversationId+':'+message.id+':'+JSON.stringify(attachments);
 const [loaded,setLoaded]=useState<{key:string;urls:Record<string,string>}>({key:'',urls:{}});
 const [broken,setBroken]=useState<Record<string,boolean>>({}),[zoom,setZoom]=useState<{name:string;url:string}|null>(null);
 useEffect(()=>{
  let active=true;setBroken({});setZoom(null);
  if(attachments.some(a=>a.mime==='image/png'||a.mime==='image/jpeg'))void call('messages.attachments.preview',{conversationId:message.conversationId,messageId:message.id}).then(urls=>{if(active)setLoaded({key,urls});}).catch(()=>{if(active)setLoaded({key,urls:{}});});
  return()=>{active=false;};
 },[key,call]);
 if(!attachments.length)return null;
 const urls=loaded.key===key?loaded.urls:{};
 return <div className="message-attachments" aria-label="消息附件">{attachments.map((attachment,index)=>{
  const image=attachment.mime==='image/png'||attachment.mime==='image/jpeg',url=urls[String(index)];
  const preview=image&&!broken[index]&&url&&/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(url);
  const type=sentFileType(attachment);
  const format=type+' · '+sizeLabel(attachment.size);
  const label=attachment.name+' · '+format;
  const open=()=>openBrowser?.({kind:'attachment',messageId:message.id,index});
  const detail=format+(image?' · '+(loaded.key===key?'缩略图不可用':'正在读取…'):'');
  const code=/^(?:[CM]?[JT]SX?|HTML?|CSS|JSONL?|XML|SQL|PY|GO|SH|RS|JAVA|CPP|SWIFT)$/.test(type);
  const file=<FileLabel icon={image?'image':code?'file-code':'file'} label={attachment.name} detail={detail} interactive={!!openBrowser}/>;
  return <Hint key={index} label={label}>{preview?<UnstyledButton type="button" className="sent-attachment-image" aria-label={`查看图片 ${attachment.name}`} onClick={()=>openBrowser?open():setZoom({name:attachment.name,url})}><img src={url} alt={attachment.name} onError={()=>setBroken(old=>({...old,[index]:true}))}/></UnstyledButton>:
   openBrowser?<UnstyledButton type="button" className="sent-attachment-file message-file-card" aria-label={'预览 '+attachment.name} onClick={open}>{file}</UnstyledButton>:<div tabIndex={0} className="sent-attachment-file message-file-card">{file}</div>}</Hint>;
 })}<Modal opened={!!zoom} onClose={()=>setZoom(null)} centered size="lg" title={zoom?.name}
   classNames={{content:'modal',header:'modal-header',body:'modal-container',title:'message-image-title'}}>
   <div className="modal-body">{zoom&&<img className="sent-attachment-zoom" src={zoom.url} alt={zoom.name}/>}</div>
   <ModalFooter onClose={()=>setZoom(null)}/>
 </Modal></div>;
}
