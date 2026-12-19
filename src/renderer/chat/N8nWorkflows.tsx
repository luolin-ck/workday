import {Button,NativeSelect,Textarea,TextInput} from '@mantine/core';
import {useEffect,useRef,useState} from 'react';
import {MCP_ADDRESS_NOTICE,hasPrivateMcpLink} from '../../shared/mcp-address';
import {n8nEndpoint,type N8nBinding,type N8nItem,type N8nReceipt,type N8nReview,type N8nScope} from '../../shared/n8n';
import {Modal,useApp} from '../shared/ui';

const statusLabels={started:'已启动，尚未确认完成',success:'执行成功',running:'执行中',waiting:'等待中',new:'排队中',error:'执行失败',canceled:'已取消',crashed:'异常终止'};
type Props=N8nScope&{offline:boolean;onClose:()=>void};

function Identity({pin}:{pin:N8nBinding}){
 return <>
  <strong><bdi>{pin.name}</bdi> · ID {pin.workflowId}</strong>
  <div>生产环境 · <bdi>{pin.endpoint}</bdi></div>
  <div>发布版 <bdi>{pin.version}</bdi> · 触发器 <bdi>{pin.trigger}</bdi>{pin.hasDraft?' · 不使用新草稿':''}</div>
  <details>
   <summary>流程与工具指纹 · {pin.digest.slice(0,12)}</summary>
   <div>SHA-256 {pin.digest}</div>
  </details>
  <div>依赖 · {pin.dependencies.map(d=><bdi key={d}>{d} </bdi>)}</div>
  <div>已核对聊天触发器。请在 n8n 确认节点凭据及使用许可。</div>
  {pin.effects.length>0&&<div>根据节点类型，可能{pin.effects.join('、')}。</div>}
  <div>还可能写入或删除数据、通知他人、转发内容或产生费用。请核对实际流程。</div>
 </>;
}

export function N8nWorkflows({conversationId,projectId,offline,onClose}:Props){
 const {state,call}=useApp();
 const scope={conversationId,projectId};
 const servers=state.mcpServers.filter(s=>!s.ownerPluginId&&n8nEndpoint(s));
 const [serverId,setServer]=useState(servers.length===1?servers[0].id:'');
 const server=servers.find(s=>s.id===serverId);
 const [query,setQuery]=useState('');
 const [list,setList]=useState<{version:number;items:N8nItem[]}>();
 const [pin,setPin]=useState<N8nBinding>();
 const [input,setInput]=useState('');
 const [review,setReview]=useState<N8nReview>();
 const [receipt,setReceipt]=useState<N8nReceipt>();
 const [uncertain,setUncertain]=useState(false);
 const [browse,setBrowse]=useState(true);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(true);
 const lock=useRef(false);
 const area=useRef<HTMLDivElement>(null);
 const active=receipt&&['started','running','waiting','new'].includes(receipt.status);
 const target=server&&{...scope,serverId:server.id,serverVersion:server.version};
 const ref=pin&&{...scope,bindingId:pin.id};
 const ready=!!server?.enabled&&server.credentialConfigured&&!server.configurationReason;
 const stale=pin&&!servers.some(s=>s.id===pin.serverId&&s.version===pin.serverVersion&&s.enabled&&s.credentialConfigured);
 const changeStep=()=>area.current?.scrollIntoView({block:'start'});

 useEffect(()=>{
  let current=true;
  void call('workflow.n8nCurrent',{conversationId,projectId}).then(value=>{
   if(!current||!value)return;
   setPin(value.pin);setReceipt(value.receipt);setUncertain(!!value.uncertain);setBrowse(false);
  }).catch(e=>{if(current)setError(e.message)}).finally(()=>{if(current)setBusy(false)});
  return ()=>{current=false};
 },[conversationId,projectId,call]);

 async function action(callback:()=>Promise<void>){
  if(lock.current||busy)return;
  lock.current=true;setBusy(true);setError('');
  try{await callback()}
  catch(e){setError(e instanceof Error?e.message:'操作未完成，请核对连接和流程')}
  finally{lock.current=false;setBusy(false)}
 }
 function reset(){
  setReceipt(undefined);setInput('');setUncertain(false);setReview(undefined);
  setQuery('');setList(undefined);setError('');
 }
 async function cancel(){
  if(ref&&review)await call('workflow.n8nCancel',{...ref,ticket:review.ticket});
  setReview(undefined);
 }
 const close=()=>{void cancel().catch(()=>{});onClose()};
 const run=async()=>{
  if(!ref||!review)return;
  try{
   const r=await call('workflow.n8nRun',{...ref,ticket:review.ticket,confirmed:true});
   setReceipt(r);setInput('');
  }catch(e){
   if((e as {code?:string}).code==='UNKNOWN'){setReceipt(undefined);setUncertain(true)}
   if((e as {code?:string}).code==='DECLINED')setReceipt(undefined);
   changeStep();
   throw e;
  }finally{setReview(undefined)}
 };
 const actions=browse?<>{pin&&<Button type="button" disabled={busy} onClick={()=>{setBrowse(false);setError('')}}>返回绑定</Button>}
  <Button type="button" className="primary" disabled={!ready||busy||offline} onClick={()=>void action(async()=>{
   if(!target)return;
   setList(undefined);
   const items=await call('workflow.n8nSearch',{...target,query});
   setList({version:target.serverVersion,items});
  })}>查询实例</Button></>:review?<><Button type="button" disabled={busy} onClick={()=>void action(cancel)}>返回修改</Button>
  <Button type="button" className="primary" disabled={busy||offline||stale} onKeyDown={e=>{if(e.repeat)e.preventDefault()}} onClick={e=>{if(e.detail<=1)void action(run)}}>确认在 n8n 运行</Button></>:
  <>{receipt&&ref&&<Button type="button" disabled={busy||offline||stale} onClick={()=>void action(async()=>{
   setReceipt(await call('workflow.n8nStatus',ref));
  })}>查询执行状态</Button>}
  {!active&&!uncertain&&<Button type="button" className="primary" disabled={busy||!input.trim()||offline||stale} onClick={()=>void action(async()=>{
   if(ref){setReview(await call('workflow.n8nPreview',{...ref,input}));changeStep()}
  })}>预览本次调用</Button>}</>;
 return <Modal title={review?'确认远端执行':browse?'n8n 实例工作流':'本次会话已绑定 n8n'} wide
   onClose={close} pending={busy} footerActions={actions}>
  <div ref={area} className="n8n-workflows">
   {error&&<div className="error" role="alert">{error}</div>}
   {offline&&<div role="status">当前离线，无法访问实例。</div>}
   {busy&&<div role="status">正在核对，请勿重复操作…</div>}
   {browse?<>
    <div>这里只查询你配置的实例。公开模板需在原平台核对许可、配置并发布，WorkDay 不导入模板。</div>
    {!servers.length?<p className="notice">请前往「插件 → MCP → 添加 n8n 连接」，保存并预览启用。需要实例级 MCP 地址和访问令牌。</p>:<>
     <NativeSelect label="目标实例" value={serverId} disabled={busy} onChange={e=>{setServer(e.target.value);setList(undefined);setError('')}}>
      <option value="">选择实例</option>
      {servers.map(s=><option value={s.id} key={s.id}>{s.name} · {new URL(s.url).host} · {s.id.slice(0,8)}</option>)}
     </NativeSelect>
     {server&&<div>目标 · <bdi>{new URL(server.url).href}</bdi> · 配置 v{server.configVersion}</div>}
     {server&&!ready&&<div role="status">请在插件页检查连接、凭据并启用。</div>}
     <TextInput label="实例搜索词（可留空，最多 20 条）" autoComplete="off" maxLength={100} value={query}
       disabled={busy} onChange={e=>{if(hasPrivateMcpLink(e.target.value)){setError(MCP_ADDRESS_NOTICE);return}setQuery(e.target.value);setList(undefined);setError('')}}/>
     <div>查询发送搜索词与条数，绑定请求所选 ID 的详情。只连接可信实例，远端操作可能被记录或触发其他行为。</div>
     {server&&list&&list.version!==server.version&&<div>连接已变更，请重新查询。</div>}
     {server&&list?.version===server.version&&list&&<>
      {!list.items.length&&<div role="status">没有可见流程，请检查搜索词和账号权限。</div>}
      {list.items.map(item=><div className="workflow-result" key={item.id}>
       <div><strong><bdi>{item.name}</bdi></strong><div>ID {item.id} · {!item.available?'未开放或无法核验':item.active?'已发布，待核对权限与依赖':'未发布'}</div></div>
       <Button type="button" size="compact-sm" disabled={!item.available||!item.active||!ready||busy||offline}
        onClick={()=>void action(async()=>{
         if(!target)return;
         const next=await call('workflow.n8nBind',{...target,workflowId:item.id,previous:pin?.id??null});
         reset();setPin(next);setBrowse(false);changeStep();
        })}>{pin?'核对并替换':'核对并绑定'}</Button>
      </div>)}
     </>}
    </>}
   </>:pin&&ref&&<>
    {!review&&<div className="workflow-heading">
     <strong>仅此对话 · 退出应用后失效</strong>
     <Button type="button" size="compact-sm" variant="subtle" disabled={busy||!!active||uncertain}
      onClick={()=>{setBrowse(true);setError('');setList(undefined)}}>更换流程</Button>
     <Button type="button" size="compact-sm" variant="subtle" disabled={busy} onClick={()=>void action(async()=>{
      await call('workflow.n8nRelease',ref);reset();setPin(undefined);setBrowse(true);
     })}>解除绑定</Button>
    </div>}
    {stale&&<div className="workflow-warning" role="status">连接已暂停或变化，请解除绑定后重新选择。</div>}
    <Identity pin={pin}/>
    {review?<>
     <strong>将发送以下完整输入</strong>
     <pre dir="auto">{review.input}</pre>
     <div>确认后将再次读取详情，调用 execute_workflow。仅使用生产版，远端可能在复核后切换版本。确认两分钟内有效。</div>
    </>:<>
     {receipt&&<div role="status">执行 #{receipt.executionId} · {statusLabels[receipt.status]}</div>}
     {receipt&&<div>查询仅发送流程与执行编号，不请求节点数据。</div>}
     {uncertain&&<div>上次启动结果未知，请先在 n8n 查证，勿重复执行。</div>}
     {(active||uncertain)?<div>解除绑定不会停止远端任务，且会移除本地查询入口。</div>:
      <Textarea label="本次远端输入" placeholder="只发送这里填写的文字" rows={3} maxLength={4000}
       value={input} disabled={busy} onChange={e=>{if(hasPrivateMcpLink(e.target.value)){setError(MCP_ADDRESS_NOTICE);return}setInput(e.target.value)}}/>}
     <div>不附带聊天、草稿、文件或项目资料。普通发送仍使用原来的对话设置。</div>
    </>}
   </>}
  </div>
 </Modal>;
}
