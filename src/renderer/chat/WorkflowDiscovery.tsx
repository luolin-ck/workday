import {N8nWorkflows} from './N8nWorkflows';
import {Button} from '@mantine/core';
import {useEffect,useRef,useState} from 'react';
import type {HarnessRef} from '../../shared/cowork';
import type {ModelRef} from '../../shared/types';
import {matchWorkflows,workflowRequest,type WorkflowEntry,type WorkflowRequest} from '../../shared/workflow-discovery';
import {useApp} from '../shared/ui';

type Run=(work:(current:()=>boolean)=>Promise<void>)=>void;
interface Options {
  scope:string;
  projectId:string|null;
  conversationId:string|null;
  model:ModelRef|null;
  enabled:boolean;
  input:string;
  edit:(value:string)=>void;
  value:HarnessRef|null;
  protectedChoice:boolean;
  select:(ref:HarnessRef|null,protect:boolean)=>void;
}
type Pin={entry:WorkflowEntry;previous:HarnessRef|null;protectedChoice:boolean};
type Results={request:WorkflowRequest;items:WorkflowEntry[]};
type Session={scope:string;held?:string;pin?:Pin;results?:Results};
const sources={builtin:'WorkDay 内置',user:'用户发布',project:'项目文件',global:'全局文件'};

function Identity({entry,loaded=false}:{entry:WorkflowEntry;loaded?:boolean}){
  return <div className="workflow-description">
    <strong role={loaded?'status':undefined}>{loaded&&'已加载 · '}<bdi>{entry.name}</bdi> · v{entry.ref.version}{loaded&&' · 等待发送'}</strong>
    <details>
      <summary>{sources[entry.source]} · {entry.ref.hash.slice(0,10)} · ID {entry.ref.id.slice(0,8)}</summary>
      <div>ID {entry.ref.id}</div><div>SHA-256 {entry.ref.hash}</div>
    </details>
    <div>依赖 · {entry.dependencies.join('、')}</div>
    {entry.blocked?<div className="workflow-warning">{entry.blocked}</div>:
      entry.confirm?<div>{entry.caution}</div>:null}
  </div>;
}

// Discovery never submits a chat. Only a subsequent normal send can consume a pin.
export function useWorkflowDiscovery(options:Options){
  const {scope,input,projectId,conversationId,model,enabled,protectedChoice,value,select}=options;
  const {call,report}=useApp();
  const [remote,setRemote]=useState<string|null>(null);
  const [session,setSession]=useState<Session>({scope});
  const current=session.scope===scope?session:{scope};
  const {results,pin}=current;
  const signature=JSON.stringify([scope,enabled,value,protectedChoice,model,input]);
  const latest=useRef(signature);latest.current=signature;
  const [offline,setOffline]=useState(globalThis.navigator?.onLine===false);
  useEffect(()=>{
    const sync=()=>setOffline(!navigator.onLine);
    window.addEventListener('online',sync);window.addEventListener('offline',sync);
    return ()=>{window.removeEventListener('online',sync);window.removeEventListener('offline',sync);};
  },[]);
  const intent=enabled&&current.held!==input?workflowRequest(input):null;
  const lookup=(ref?:HarnessRef)=>call('harness.discover',{projectId,conversationId,model,...(ref?{ref}:{})});
  const selected=(entry:WorkflowEntry):Pin=>({entry,previous:value,protectedChoice});
  const reset=()=>setSession({scope});
  async function discover(request:WorkflowRequest,isCurrent:()=>boolean,submitted=false){
    const items=await lookup();
    if(!isCurrent()||signature!==latest.current)return;
    const {auto}=matchWorkflows(request,items,protectedChoice);
    const held=request.kind==='task'?input:current.held;
    if(submitted&&request.kind!=='task')options.edit('');
    if(auto&&submitted){
      select(auto.ref,true);
      setSession({scope,held,pin:selected(auto)});
    }else setSession({...current,held,results:{request,items}});
  }
  async function verify(ref:HarnessRef){
    const [entry]=await lookup(ref);
    if(entry.blocked)throw Error(entry.blocked);
    return entry;
  }
  async function beforeSend(){
    if(!pin||!value)return;
    const entry=await verify(value);
    if(entry.routeHash!==pin.entry.routeHash||entry.confirm!==pin.entry.confirm)
      throw Error('来源或依赖已变化，请重新选择工作流');
    if(signature!==latest.current)throw Error('对话设置已变化，请确认后再发送');
  }
  function panel(run:Run,disabled:boolean){
    if(!enabled||(!results&&!pin))return null;
    const {native,external}=matchWorkflows(results?.request??{kind:'find',terms:[]},results?.items??[],protectedChoice);
    const choose=(item:WorkflowEntry)=>run(async isCurrent=>{
      const entry=await verify(item.ref);
      if(!isCurrent()||signature!==latest.current)return;
      if(entry.source!==item.source||entry.name!==item.name||entry.caution!==item.caution||entry.routeHash!==item.routeHash)
        throw Error('来源或依赖已变化，请刷新结果后重新选择');
      select(entry.ref,true);
      setSession({...current,results:undefined,pin:selected(entry)});
    });
    const undo=()=>{
      if(!pin)return;
      select(pin.previous,pin.protectedChoice);
      setSession({...current,pin:undefined});
    };
    return <section className="workflow-discovery" aria-label="工作流发现">
      {pin&&<div className="workflow-result">
        <Identity entry={pin.entry} loaded/>
        <Button type="button" size="compact-sm" variant="subtle" disabled={disabled} onClick={undo}>撤销加载</Button>
      </div>}
      {results&&<>
        <div className="workflow-heading">
          <strong>本地检索 · {native.length+external.length} 项</strong>
          {external.some(e=>e.key==='n8n')&&<Button type="button" size="compact-sm" variant="subtle" disabled={disabled}
            onClick={()=>setRemote(scope)}>n8n 实例</Button>}
          <Button type="button" size="compact-sm" variant="subtle" disabled={disabled}
            onClick={()=>run(check=>discover(results.request,check))}>刷新结果</Button>
          <Button type="button" size="compact-sm" variant="subtle" disabled={disabled}
            onClick={()=>setSession({...current,results:undefined})}>关闭结果</Button>
        </div>
        <div role="status">{!native.length&&!external.length?'未找到匹配工作流。':
          !native.length?'外部条目仅供浏览。':protectedChoice?'已保留当前选择，替换后生效。':results.request.kind==='find'?'选择原生流程后，再发送任务。':'未自动加载，请核对来源并选择。'}
          {results.request.kind==='task'&&' 原文已保留，再次发送将使用当前选择。'}</div>
        {native.map(item=><div key={item.ref.id} className="workflow-result">
          <Identity entry={item}/>
          <Button type="button" size="compact-sm" variant="subtle" disabled={disabled||!!item.blocked}
            onClick={()=>choose(item)}>{protectedChoice?'替换':'加载'}</Button>
        </div>)}
        {external.map(item=><div key={item.key} className="workflow-result">
          <div className="workflow-description">
            <strong>{item.platform} · {item.name}</strong>
            <div>公开模板 · WorkDay 未兼容，需适配 · 原平台运行</div>
            <div>{item.key==='n8n'?'模板 #1954 · 版本未核实':'标注 Dify 1.13.0'} · 许可待核实</div>
            <div>依赖 · {item.dependencies}</div>
          </div>
          <Button type="button" size="compact-sm" variant="subtle" disabled={disabled||offline}
            onClick={()=>void call('workflow.openSource',{key:item.key}).catch(()=>report('原站暂时无法打开，请检查网络或浏览器。'))}>{offline?'当前离线':'查看原站'}</Button>
        </div>)}
        {!!external.length&&<div>模板仅供浏览。已部署的 n8n 流程可在实例中单独查询。</div>}
      </>}
      {remote===scope&&(conversationId?
        <N8nWorkflows key={scope} conversationId={conversationId} projectId={projectId} offline={offline} onClose={()=>setRemote(null)}/>:
        <div role="status">请先打开一条已有对话，再从工作流发现中选择 n8n 实例。</div>)}
    </section>;
  }
  return {intent,reset,panel,beforeSend,routeHash:pin?.entry.routeHash,open:enabled&&!!(results||pin),
    browse:(run:Run)=>run(check=>discover({kind:'find',terms:[]},check)),
    submit:(run:Run)=>{if(intent)run(check=>discover(intent,check,true));}};
}
