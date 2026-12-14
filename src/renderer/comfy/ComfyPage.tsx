import {useCallback,useEffect,useRef,useState} from 'react';
import {Button,Loader,Menu,SegmentedControl,TextInput,UnstyledButton} from '@mantine/core';
import type {BrowserCommand} from '../../shared/browser';
import type {ComfyFlow,ComfyNetwork} from '../../shared/comfy';
import {HarnessPage} from '../harness/HarnessPage';
import {CatalogListItem} from '../shared/CatalogListItem';
import {Field,Hint,InputError,Modal,useAction,useApp} from '../shared/ui';
import {Icon} from '../shared/icons';
import {useViewport} from '../shared/useViewport';
import './comfy.css';

function NetworkSettings({current,error,onClose}:{current:ComfyNetwork;error?:string;onClose:()=>void}){
 const {call}=useApp();
 const [mode,setMode]=useState(current.mode);
 const [port,setPort]=useState(current.mode==='proxy'?String(current.port):'');
 async function save(){
  const number=Number(port);
  if(mode==='proxy'){
   if(!/^[0-9]{1,5}$/.test(port)||number<1||number>65535)throw new InputError('请输入 1 到 65535 之间的代理端口。');
   if(number===8188)throw new InputError('8188 是本机 ComfyUI 的服务端口，请填写代理程序的 HTTP 端口。');
  }
  const network:ComfyNetwork=mode==='proxy'?{mode,port:number}:{mode};
  try{await call('comfy.setNetwork',{network});}
  catch(reason){throw new InputError(reason instanceof Error?reason.message:'网络设置保存失败，请重试。');}
 }
 return <Modal title="ComfyUI 网络设置" onClose={onClose} onSubmit={save}>
  {error&&<p role="alert" className="error">{error}</p>}
  <div className="field">
   <SegmentedControl<ComfyNetwork['mode']> fullWidth aria-label="联网方式" value={mode} onChange={setMode}
    data={[{value:'local',label:'仅本机'},{value:'system',label:'跟随系统'},{value:'proxy',label:'本机 HTTP 代理'}]}/>
  </div>
  {mode==='proxy'&&<Field label="代理端口" hint="地址固定为 127.0.0.1，请填写本机代理程序的 HTTP 端口。">
   <TextInput inputMode="numeric" autoComplete="off" value={port} onChange={e=>setPort(e.currentTarget.value)}/>
  </Field>}
  <p>{mode==='local'?'本机画布无需登录。聊天和定时任务都在本机运行 ComfyUI 工作流。':
   '保存后，点击「打开云端」在独立窗口访问 Comfy Cloud。本机画布、聊天和定时任务仍使用本机服务。'}</p>
  {mode!=='local'&&<p className="muted">云端可能需要登录或付费，可用性取决于所在地区。本机工作流不会自动上传。</p>}
  {current.mode!=='local'&&<p className="muted">切换网络前，请先关闭云端窗口。</p>}
 </Modal>;
}

function NetworkActions(){
 const {state,call}=useApp();
 const network:ComfyNetwork=state.comfyNetwork??{mode:'local'};
 const [settings,setSettings]=useState<{error?:string}>();
 const {busy,run}=useAction(message=>{if(message)setSettings({error:message});});
 const label={local:'仅本机',system:'系统网络',proxy:'本机代理'}[network.mode];
 async function openCloud(){
  try{await call('comfy.openCloud',{});}
  catch(reason){throw new InputError(reason instanceof Error?reason.message:'无法打开云端，请检查网络设置。');}
 }
 return <>
  <Hint label="ComfyUI 网络设置">
   <Button aria-label="ComfyUI 网络设置" aria-description={label} aria-haspopup="dialog" variant="subtle" onClick={()=>setSettings({})}>
    <Icon name="globe" size="sm"/>{label}
   </Button>
  </Hint>
  {network.mode!=='local'&&<Button loading={busy} onClick={()=>void run(openCloud)}>打开云端<Icon name="arrow-up-right" size="sm"/></Button>}
  {settings&&<NetworkSettings current={network} error={settings.error} onClose={()=>setSettings(undefined)}/>}
 </>;
}

const tabs=['对话流程','生图工作流','画布'] as const;
type Tab=typeof tabs[number];
type SaveDialog={name:string;file?:File};
type CanvasPhase='opening'|'setup'|'external'|'installing'|'ready'|'failed';
export function ComfyPage({initialFlowHash}:{initialFlowHash?:string}={}){
 const {state,call}=useApp();
 const [tab,setTab]=useState<Tab>(initialFlowHash?'生图工作流':'对话流程');
 const [phase,setPhase]=useState<CanvasPhase>('opening');
 const ready=phase==='ready';
 const [error,setError]=useState('');
 const [save,setSave]=useState<SaveDialog>();
 const [canvasName,setCanvasName]=useState('');
 const [loadingFlow,setLoadingFlow]=useState(false);
 const [detail,setDetail]=useState<ComfyFlow|undefined>(()=>state.comfyWorkflows?.find(flow=>flow.ref.hash===initialFlowHash));
 const [remove,setRemove]=useState<ComfyFlow>();
 const input=useRef<HTMLInputElement>(null);
 useEffect(()=>{
  if(tab!=='画布'){setPhase('opening');return;}
  if(phase!=='opening'&&phase!=='installing')return;
  let alive=true;
  setError('');
  const installing=phase==='installing';
  const pending=installing?call('comfy.install',{}):call('comfy.open',{});
  void pending.then(result=>{
   if(alive)setPhase(installing?'opening':result===true?'ready':result);
  }).catch(reason=>{
   if(!alive)return;
   setError(reason instanceof Error?reason.message:installing?'安装失败，请重试。':'无法连接本机 ComfyUI，请重试。');
   setPhase(installing?'setup':'failed');
  });
  return ()=>{alive=false;};
 },[call,phase,tab]);
 const resize=useCallback((command:BrowserCommand)=>{
  const bounds=command.type==='bounds'?{x:command.x,y:command.y,width:command.width,height:command.height}:null;
  void call('comfy.viewport',{bounds}).catch(e=>{if(bounds){setError(e.message);setPhase('failed');}});
 },[call]);
 const canvas=useViewport(tab==='画布'&&ready?'canvas':undefined,false,resize);
 const flows=state.comfyWorkflows??[];
 async function publish(){
  if(!save)return;
  if(!save.name.trim())throw new InputError('请填写工作流名称');
  if(save.file&&save.file.size>2*1024*1024)throw new InputError('工作流文件不能超过 2 MB');
  await call('comfy.save',{name:save.name.trim(),json:await save.file?.text()});
  if(!save.file)setCanvasName(save.name.trim());
  setTab('生图工作流');
 }
 async function openFlow(){
  if(!detail)return;
  setLoadingFlow(true);
  try{
   await call('comfy.load',{ref:detail.ref});
   setCanvasName(detail.builtin?'':detail.name);
   setPhase('ready');
   setError('');
   setTab('画布');
  }catch(reason){
   throw new InputError(reason instanceof Error?reason.message:'无法打开工作流，请检查本机 ComfyUI');
  }finally{setLoadingFlow(false);}
 }
 return <section className="page comfy-page">
  <header className="comfy-toolbar">
   <h1>工作流</h1>
   <div className="tabs comfy-switch" role="group" aria-label="工作流视图">
    {tabs.map(name=>
     <UnstyledButton type="button" key={name} aria-pressed={tab===name} onClick={()=>setTab(name)}>{name}</UnstyledButton>)}
   </div>
   {tab!=='对话流程'&&<div className="comfy-actions">
    <input type="file" ref={input} accept=".json,application/json" hidden onChange={e=>{
     const file=e.currentTarget.files?.[0];
     if(file)setSave({file,name:file.name.replace(/\.json$/i,'').slice(0,100)});
     e.currentTarget.value='';
    }}/>
    <NetworkActions/>
    <Button onClick={()=>input.current?.click()}>导入 API</Button>
    {tab==='画布'&&<Button className="primary" disabled={!ready} onClick={()=>setSave({name:canvasName})}>保存工作流</Button>}
   </div>}
  </header>
  {tab==='画布'&&<div className="comfy-canvas" ref={canvas} aria-label="ComfyUI 画布">
   {phase==='setup'&&<div className="comfy-loading">
    <h2><Icon name="workflow"/>本机 ComfyUI 画布</h2>
    <p>首次使用需联网下载约 350 MB，模型需另行准备。<br/>安装后自动启动，更新 WorkDay 时保留。</p>
    {error&&<p role="alert">{error}</p>}
    <div className="comfy-setup-actions">
     <Button variant="subtle" onClick={()=>setPhase('opening')}>重新连接</Button>
     <Button className="primary" onClick={()=>setPhase('installing')}>{error?'重试安装':'安装并启动'}</Button>
    </div>
   </div>}
   {(phase==='external'||phase==='failed')&&<div className="comfy-loading">
    {phase==='external'?<p>请在本机启动 ComfyUI 服务（127.0.0.1:8188），然后重试。</p>:<p role="alert">{error}</p>}
    <Button onClick={()=>setPhase('opening')}>重试</Button>
   </div>}
   {(phase==='opening'||phase==='installing')&&<div className="comfy-loading" role="status">
    <Loader size="sm"/>
    <p>{phase==='installing'?'正在下载并安装 ComfyUI，可先使用其他页面。':'正在连接本机 ComfyUI…'}</p>
   </div>}
  </div>}
  {tab==='生图工作流'&&<div className="comfy-list">
   <p className="muted">在聊天或定时任务中选择以下工作流即可运行。将 <code>{'{{prompt}}'}</code> 填入节点的文本框，运行时会替换为本次提示词。</p>
   <div className="plugin-list" role="list" aria-label="生图工作流">
    {[...flows].sort((a,b)=>Number(a.builtin)-Number(b.builtin)).map(flow=><CatalogListItem key={flow.ref.hash}
     className={flow.builtin?'catalog-sample':undefined} name={flow.name} icon={<Icon name="image"/>}
     description={flow.builtin?'示例 · 用文字生成色卡，无需模型':(flow.usesPrompt?'使用提示词':'使用固定输入')+' · '+flow.ref.hash.slice(0,8)}
     status={flow.builtin?{icon:'sparkles',label:'内置示例'}:{icon:'check',label:'已保存'}}
     meta="ComfyUI" onOpen={()=>setDetail(flow)}>
     <Menu.Item aria-label={'在画布中打开 '+flow.name} onClick={()=>setDetail(flow)}>在画布中打开</Menu.Item>
     {!flow.builtin&&<Menu.Item aria-label={'移除 '+flow.name} color="var(--danger)" leftSection={<Icon name="trash" size="sm"/>}
       onClick={()=>setRemove(flow)}>移除工作流</Menu.Item>}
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
