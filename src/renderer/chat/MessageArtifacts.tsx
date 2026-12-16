import { Button, UnstyledButton } from '@mantine/core';
import { useContext, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { BrowserTarget } from '../../shared/browser';
import type { WorkArtifact } from '../../shared/cowork';
import type { MediaArtifact, Message } from '../../shared/types';
import { Icon } from '../shared/icons';
import { Hint, Modal, RuntimeContext, useAction, useApp } from '../shared/ui';
import { WorkFileContents } from './cowork';

type Output = {
  target: Extract<BrowserTarget,{kind:'artifact'}> | {kind:'media';messageId:string;index:number};
  id: string; label: string;
};

export function sizeLabel(size:number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024*1024) return `${Math.ceil(size/1024)} KB`;
  return `${(size/1024/1024).toFixed(1)} MB`;
}

export function FileLabel({icon,label,detail,interactive=true}:{
  icon:'file'|'file-code'|'file-diff'|'globe'|'image';label:string;detail:string;interactive?:boolean;
}) {
  return <>
    <Icon name={icon}/>
    <span><strong>{label}</strong><small>{detail}</small></span>
    {interactive && <Icon name="arrow-up-right" size="sm"/>}
  </>;
}

function LocalPreview({output,onClose}:{output:Output;onClose:()=>void}) {
  const {call}=useApp();
  const {busy,run}=useAction();
  const [content,setContent]=useState<{dataUrl:string} | {mime:string;text:string}>();
  const [error,setError]=useState('');
  const {target,id}=output;
  useEffect(()=>{
    let current=true;
    const read=target.kind==='media'
      ? call('media.read',{messageId:target.messageId,artifactId:id})
      : call('work.artifact.read',{workId:target.workId,artifactId:id});
    void read.then(value=>{if(current)setContent(value);}).catch(reason=>{if(current)setError(String(reason.message??reason));});
    return ()=>{current=false;};
  },[call,target,id]);
  function open(directory:boolean) {
    void run(()=>target.kind==='media'
      ? call('media.open',{messageId:target.messageId,artifactId:id,directory})
      : call('work.artifact.open',{workId:target.workId,artifactId:id,directory}));
  }
  return <Modal title={output.label} wide onClose={onClose} footerActions={<>
    <Button type="button" disabled={busy} onClick={()=>open(true)}>打开所在目录</Button>
    <Button type="button" className="primary" disabled={busy} onClick={()=>open(false)}>打开文件</Button>
  </>}>
    {error ? <p role="alert">{error}</p> : !content ? <p role="status">正在读取文件…</p> :
      'dataUrl' in content ? <img className="sent-attachment-zoom" src={content.dataUrl} alt={output.label}/> :
      <WorkFileContents name={output.label} mime={content.mime} text={content.text}/>}
  </Modal>;
}

function MediaTile({messageId,media,label,description,onOpen}:{
  messageId:string;media:MediaArtifact;label:string;description:string;onOpen:()=>void;
}) {
  const {call}=useApp();
  const tile=useRef<HTMLButtonElement>(null);
  const [nearby,setNearby]=useState(false);
  const [url,setUrl]=useState('');
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const node=tile.current;
    if (nearby || !node) return;
    if (typeof IntersectionObserver==='undefined') {setNearby(true);return;}
    const observer=new IntersectionObserver(([entry])=>{
      if (entry.isIntersecting) setNearby(true);
    },{root:node.closest('.messages'),rootMargin:'320px 0px'});
    observer.observe(node);
    return ()=>observer.disconnect();
  },[nearby]);
  useEffect(()=>{
    if (!nearby) return;
    let current=true;
    void call('media.read',{messageId,artifactId:media.id}).then(({dataUrl})=>{
      if (!dataUrl.startsWith('data:'+media.mime+';base64,')) throw Error('文件格式与图片记录不符');
      if (current) setUrl(dataUrl);
    }).catch(reason=>{if(current)setError(reason instanceof Error ? reason.message : String(reason));});
    return ()=>{current=false;};
  },[call,messageId,media.id,media.mime,attempt,nearby]);
  function open() {
    if (error) {setError('');setUrl('');setAttempt(value=>value+1);}
    onOpen();
  }
  const dimensions={'--media-width':media.width+'px','--media-ratio':media.width/media.height} as CSSProperties;
  return <UnstyledButton ref={tile} type="button" className="message-artifact message-artifact-media" style={dimensions} onFocus={()=>setNearby(true)}
    aria-label={'预览 '+label} title={error || label+' · '+description} onClick={open}>
    <span className="message-artifact-frame">
      {url && !error ? <img src={url} width={media.width} height={media.height} alt={label} decoding="async"
        onError={()=>setError('图片文件无法解码')}/> :
        <span className="message-artifact-placeholder" role="status">{error?'图片暂时无法显示，点击重新打开':'正在读取图片…'}</span>}
    </span>
    <span className="message-artifact-caption">{media.mime==='image/gif'?'动图 · '+media.frameCount+' 帧':label}</span>
  </UnstyledButton>;
}

export function useOutputPreview(archived?:boolean) {
  const openBrowser=useContext(RuntimeContext)?.openBrowser;
  const [local,setLocal]=useState<Output|null>(null);
  function open(output:Output) {
    if (openBrowser && !archived) openBrowser(output.target);
    else setLocal(output);
  }
  function openFile(file:WorkArtifact,{label=file.name,fragment}:{label?:string;fragment?:string}={}) {
    open({id:file.id,label,target:{kind:'artifact',workId:file.workId,artifactId:file.id,fragment}});
  }
  const preview=local && <LocalPreview key={local.id} output={local} onClose={()=>setLocal(null)}/>;
  return {open,openFile,openBrowser,preview};
}

export function MessageArtifacts({message,artifacts=[],archived}:{message?:Message;artifacts?:WorkArtifact[];archived?:boolean}) {
  const {open,openFile,preview}=useOutputPreview(archived);
  const hasAnimation=message?.media?.some(item=>item.mime==='image/gif');
  const nameCounts=new Map<string,number>();
  for (const file of artifacts) nameCounts.set(file.name,(nameCounts.get(file.name)??0)+1);
  if (!message?.media?.length && !artifacts.length) return null;
  return <div className="message-artifacts" role="group" aria-label={message?'回复产物':'工作文件'}>
  {message?.media?.map((media,index)=>{
    const gif=media.mime==='image/gif';
    const label=(gif?'动图':hasAnimation?'帧表':'图片')+' '+media.name;
    const description=media.width+'×'+media.height+(gif?' · '+media.frameCount+' 帧':'');
    return <MediaTile key={message.id+':'+media.id+':'+media.sha256} messageId={message.id} media={media} label={label} description={description}
      onOpen={()=>open({id:media.id,label,target:{kind:'media',messageId:message.id,index}})}/>;
  })}
  {artifacts.map(file=>{
    const status=file.validation.status==='valid'?'已验证':file.validation.status==='invalid'?'验证未通过':'待验证';
    const duplicate=(nameCounts.get(file.name)??0)>1;
    const version='v'+file.revision;
    const label=duplicate ? file.name+' · '+version : file.name;
    const format={'text/html':'HTML','text/markdown':'Markdown','text/plain':'文本'}[file.mime];
    const detail=format+' · '+sizeLabel(file.bytes);
    const description=[...(duplicate?[]:[version]),status,detail,...file.validation.errors].join(' · ');
    return <Hint key={file.workId+':'+file.id} label={label+' · '+description}>
      <UnstyledButton type="button" className="message-artifact message-artifact-file message-file-card" aria-label={'预览 '+label}
        onClick={()=>openFile(file,{label})}>
        <FileLabel icon={file.mime==='text/html'?'file-code':'file'} label={file.name} detail={duplicate?version+' · '+detail:detail}/>
      </UnstyledButton>
    </Hint>;
  })}
  {preview}
  </div>;
}

export function UnboundWorkFiles({artifacts,archived}:{artifacts:WorkArtifact[];archived?:boolean}) {
  return <MessageArtifacts artifacts={artifacts} archived={archived}/>;
}
