import {useCallback,useEffect,useRef,useState} from 'react';
import {ActionIcon,Button,Loader,TextInput} from '@mantine/core';
import type {BrowserCommand} from '../../shared/browser';
import type {ComfyFlow} from '../../shared/comfy';
import {HarnessPage} from '../harness/HarnessPage';
import {CatalogListItem} from '../shared/CatalogListItem';
import {Field,Hint,InputError,Modal,useApp} from '../shared/ui';
import {Icon} from '../shared/icons';
import {useViewport} from '../shared/useViewport';
import './comfy.css';

type Tab='画布'|'工作流'|'对话流程';
type SaveDialog={name:string;file?:File};
export function ComfyPage({initialFlowHash}:{initialFlowHash?:string}={}){
 const {state,call}=useApp();
 const [tab,setTab]=useState<Tab>(initialFlowHash?'工作流':'画布');
 const [retry,setRetry]=useState(0);
 const [ready,setReady]=useState(false);
 const [error,setError]=useState('');
 const [save,setSave]=useState<SaveDialog>();
 const [canvasName,setCanvasName]=useState('');
 const [loadingFlow,setLoadingFlow]=useState(false);
 const [detail,setDetail]=useState<ComfyFlow|undefined>(()=>state.comfyWorkflows?.find(flow=>flow.ref.hash===initialFlowHash));
 const [remove,setRemove]=useState<ComfyFlow>();
 const input=useRef<HTMLInputElement>(null);
 useEffect(()=>{
  if(tab!=='画布'){setReady(false);return;}
  if(ready&&!error)return;
  let alive=true;
  setReady(false);setError('');
  void call('comfy.open',{}).then(()=>{if(alive)setReady(true);})
   .catch(e=>{if(alive)setError(e.message);});
  return ()=>{alive=false;};
 },[call,retry,tab]);
 const resize=useCallback((command:BrowserCommand)=>{
  const bounds=command.type==='bounds'?{x:command.x,y:command.y,width:command.width,height:command.height}:null;
  void call('comfy.viewport',{bounds}).catch(e=>{if(bounds)setError(e.message);});
 },[call]);
 const canvas=useViewport(tab==='画布'&&ready&&!error?'canvas':undefined,false,resize);
 const flows=state.comfyWorkflows??[];
 async function publish(){
  if(!save)return;
  if(!save.name.trim())throw new InputError('请填写工作流名称');
  if(save.file&&save.file.size>2*1024*1024)throw new InputError('工作流文件不能超过 2 MB');
  await call('comfy.save',{name:save.name.trim(),json:await save.file?.text()});
  if(!save.file)setCanvasName(save.name.trim());
  setTab('工作流');
 }
 async function openFlow(){
  if(!detail)return;
  setLoadingFlow(true);
  try{
   await call('comfy.load',{ref:detail.ref});
   setCanvasName(detail.builtin?'':detail.name);
   setReady(true);
   setError('');
   setTab('画布');
  }catch(reason){
   throw new InputError(reason instanceof Error?reason.message:'无法打开工作流，请检查本机 ComfyUI');
  }finally{setLoadingFlow(false);}
 }
 return <section className="comfy-page">
  <header className="comfy-toolbar">
   <h1>ComfyUI</h1>
   <div className="comfy-switch" role="group" aria-label="ComfyUI 视图">
    {(['画布','工作流','对话流程'] as const).map(name=>
     <Button key={name} aria-pressed={tab===name} variant={tab===name?'light':'subtle'} onClick={()=>setTab(name)}>{name}</Button>)}
   </div>
   {tab!=='对话流程'&&<div className="comfy-actions">
    <input type="file" ref={input} accept=".json,application/json" hidden onChange={e=>{
     const file=e.currentTarget.files?.[0];
     if(file)setSave({file,name:file.name.replace(/\.json$/i,'').slice(0,100)});
     e.currentTarget.value='';
    }}/>
    <Button onClick={()=>input.current?.click()}>导入 API</Button>
    {tab==='画布'&&<Button className="primary" disabled={!ready} onClick={()=>setSave({name:canvasName})}>保存工作流</Button>}
   </div>}
  </header>
  {tab==='画布'&&<div className="comfy-canvas" ref={canvas} aria-label="ComfyUI 画布">
   {error?<div className="comfy-loading"><p role="alert">{error}</p><Button onClick={()=>setRetry(v=>v+1)}>重试</Button></div>:
    !ready&&<div className="comfy-loading" role="status"><Loader size="sm"/><p>正在连接本机 ComfyUI…</p></div>}
  </div>}
  {tab==='工作流'&&<div className="comfy-list">
   <p className="muted">在聊天或定时任务中选择以下工作流即可运行。将 <code>{'{{prompt}}'}</code> 填入节点的文本框，运行时会替换为本次提示词。</p>
   <div className="plugin-list" role="list" aria-label="ComfyUI 工作流">
    {flows.map(flow=><CatalogListItem key={flow.ref.hash} name={flow.name} icon={<Icon name="image"/>}
     description={flow.builtin?'内置示例 · 用文字生成色卡，无需模型':(flow.usesPrompt?'使用提示词':'使用固定输入')+' · '+flow.ref.hash.slice(0,8)}
     meta="ComfyUI" inlineActions onOpen={()=>setDetail(flow)}>
     <Button variant="subtle" size="compact-sm" aria-label={'在画布中打开 '+flow.name} onClick={()=>setDetail(flow)}>在画布中打开</Button>
     {!flow.builtin&&<Hint label="移除工作流"><ActionIcon aria-label={'移除 '+flow.name} onClick={()=>setRemove(flow)}><Icon name="trash"/></ActionIcon></Hint>}
    </CatalogListItem>)}
   </div>
  </div>}
  {tab==='对话流程'&&<HarnessPage/>}
  {save&&<Modal title={save.file?'导入 API 工作流':'保存工作流'} onClose={()=>setSave(undefined)} onSubmit={publish}>
   <Field label="工作流名称"><TextInput required data-autofocus maxLength={100} value={save.name} onChange={e=>setSave({...save,name:e.target.value})}/></Field>
   <p className="notice">{save.file?'只导入可信的 ComfyUI API 格式 JSON 文件。':'保存当前画布的执行版本，已绑定的定时任务不会更改。'}节点中的 <code>{'{{prompt}}'}</code> 会替换为聊天或计划的提示词。</p>
  </Modal>}
  {detail&&<Modal title={detail.name} confirmation submit="在画布中打开" onSubmit={openFlow} onClose={()=>setDetail(undefined)}>
   <p>{detail.builtin?'输入任意文字，即可生成对应的色卡。相同文字会得到相同颜色。':detail.usesPrompt?'工作流将接收本次输入的提示词。':'工作流将使用保存时的节点参数。提示词只用于记录。'}</p>
   <p className="muted">打开聊天或创建定时任务，在「选择工作流」中选择此项。运行结果会保存到聊天。</p>
   <p className="notice">请先保存画布中未完成的编辑。将打开一份可编辑的副本，不会自动运行。{detail.builtin?'画布使用固定颜色，文字转色卡在聊天和计划中生效。':''}</p>
   {loadingFlow&&<p role="status" className="muted">正在连接本机 ComfyUI 并打开工作流…</p>}
  </Modal>}
  {remove&&<Modal title="移除工作流" confirmation submit="移除" onClose={()=>setRemove(undefined)} onSubmit={async()=>{await call('comfy.remove',{ref:remove.ref});}}>
   <p>移除「{remove.name}」后，聊天中已生成的图片仍会保留。</p>
  </Modal>}
 </section>;
}
