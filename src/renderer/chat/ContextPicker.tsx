import {taskCalendarDate} from '../../shared/dates';
import {selectTask,verifyConversation} from './context-selection';
import {useSkillCatalog} from './useSkillCatalog';
import {ActionIcon,Button,Checkbox,Menu,TextInput,UnstyledButton} from '@mantine/core';
import {useEffect,useRef,useState,useImperativeHandle,type Ref} from 'react';
import {contextIcons,addContextReference} from './composer-commands';
import type {ContextOwner,ConversationReference} from '../../shared/chat-context';
import type {ContextSelection,PluginRef,VersionRef} from '../../shared/types';
import {Icon,type IconName} from '../shared/icons';
import {Hint,InputError,Modal,useApp} from '../shared/ui';
import {takePluginPicker,subscribePluginPicker,preparePluginManagement} from '../plugin/plugin-trial';
import {componentDescription} from '../../shared/component-description';
function compactPlugins(refs:PluginRef[]){return refs.filter(p=>p.skillId||p.mcpRefs.some(m=>m.capabilityNames.length));}
export function withoutPlugin(value:ContextSelection,id:string){const owned=value.pluginRefs?.find(p=>p.id===id);if(!owned)return value;return {...value,skillRef:owned.skillId===value.skillRef?.id?null:value.skillRef,mcpRefs:value.mcpRefs.map(m=>({...m,capabilityNames:m.capabilityNames.filter(name=>!owned.mcpRefs.some(r=>r.id===m.id&&r.capabilityNames.includes(name)))})).filter(m=>m.capabilityNames.length),pluginRefs:value.pluginRefs?.filter(p=>p.id!==id)};}
export type ContextPickerPanel='conversations'|'skills'|'plugins'|'tasks';
export interface ContextPickerController {open:(panel:ContextPickerPanel,pluginId?:string)=>void;upload:()=>void}
type HistoryChoice={from:string;to:string;pressed:boolean;disabled?:boolean;onToggle:()=>void};
export function ContextPicker({value,onChange,onInvokeSkill,owner,disabled,onUpload,onReference,controllerRef,scopeKey,management=false,componentActions,homeDate,history}:{history?:HistoryChoice;homeDate?:string|null;value:ContextSelection;onChange:(value:ContextSelection)=>void;onInvokeSkill?:(ref:VersionRef)=>void;owner:ContextOwner;disabled:boolean;onUpload:()=>void;onReference?:()=>void;controllerRef?:Ref<ContextPickerController>;scopeKey?:string;management?:boolean;componentActions?:{choose:()=>void;end:()=>void}}){
 const {state,call,report,go}=useApp();const catalog=useSkillCatalog(owner.projectId);const [panel,setPanel]=useState<ContextPickerPanel|null>(null),[query,setQuery]=useState(''),[references,setReferences]=useState<ConversationReference[]>([]),[selectedPlugin,setSelectedPlugin]=useState<string|null>(null),[pluginSkill,setPluginSkill]=useState<string|null>(null),[pluginTools,setPluginTools]=useState<Record<string,string[]>>({});
 const scope=JSON.stringify([owner,scopeKey]),latest=useRef({scope,value,onChange,disabled,alive:true});latest.current={scope,value,onChange,disabled,alive:true};
 const permitted=()=>latest.current.alive&&latest.current.scope===scope&&!latest.current.disabled;
 useEffect(()=>{latest.current.alive=true;return()=>{latest.current.alive=false;};},[]);useEffect(()=>{setPanel(null);setQuery('');setReferences([]);setSelectedPlugin(null);},[scope,disabled]);
 const [checking,setChecking]=useState(false),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const check=useRef(0);
 async function toggleReference(ref:ConversationReference,checked:boolean) {
   if(!permitted()||checking)return;
   const ticket=++check.current;
   setError('');
   try {
     if(checked){
       setChecking(true);
       await verifyConversation(call,owner,ref);
     }
     if(ticket!==check.current||!permitted())return;
     const current=latest.current,refs=current.value.conversationRefs??[];
     const next=checked?addContextReference(current.value,{kind:'conversation',id:ref.id,version:ref.version,digest:ref.digest}):
       {...current.value,conversationRefs:refs.filter(item=>item.id!==ref.id)};
     current.onChange(next);
   }catch(e){if(ticket===check.current&&permitted())setError(e instanceof Error?e.message:String(e));}
   finally{if(ticket===check.current&&permitted())setChecking(false);}
 }
 const initialPicker=useRef<{scope:string;pluginId:string}|null>(null);
 const pickerRuntime=useRef({plugins:state.plugins,report});pickerRuntime.current={plugins:state.plugins,report};
 useEffect(()=>{
  function showIntent(replay=false){
   if(!permitted())return;
   const requested=takePluginPicker(owner.conversationId);
   if(requested)initialPicker.current={scope,pluginId:requested};
   else if(initialPicker.current?.scope!==scope)initialPicker.current=null;
   const intent=requested||replay?initialPicker.current:null;
   if(!intent)return;
   if(!pickerRuntime.current.plugins.some(p=>p.id===intent.pluginId&&p.enabled)){pickerRuntime.current.report('插件已停用或移除。');return;}
   setQuery('');setPanel('plugins');setSelectedPlugin(intent.pluginId);setPluginSkill(null);setPluginTools({});
  }
  const unsubscribe=subscribePluginPicker(owner.conversationId,()=>showIntent());
  showIntent(true);
  return unsubscribe;
 },[scope]);
 useEffect(()=>{
   check.current++;
   setChecking(false);
   setError('');
   if(panel!=='conversations')return;
   setReferences([]);setLoading(true);
   let active=true;
   void call('context.conversations',{owner,query})
     .then(items=>{if(active&&permitted())setReferences(items);})
     .catch(e=>{if(active&&permitted())setError(e.message);})
     .finally(()=>{if(active&&permitted())setLoading(false);});
   return()=>{active=false;};
 },[panel,query,scope]);

 function open(panel:ContextPickerPanel,pluginId?:string){
  if(management&&panel!=='conversations'){report('管理对话不能混合普通组件，请新建普通聊天。');return;}
  if(!permitted())return;
  if(pluginId&&!state.plugins.some(p=>p.id===pluginId&&p.enabled)){report('插件已停用或移除。');return;}
  setQuery('');setSelectedPlugin(pluginId??null);setPluginSkill(null);setPluginTools({});setPanel(panel);
 }
 useImperativeHandle(controllerRef,()=>({open,upload:()=>{if(permitted())onUpload();}}));
 const plugin=panel==='plugins'?state.plugins.find(p=>p.id===selectedPlugin&&p.enabled):undefined;
 const grants=state.grants.filter(g=>!g.revoked&&g.capabilityType==='tool'&&g.scopeType==='conversation'&&g.scopeId===owner.conversationId);
 const servers=plugin?state.mcpServers.filter(m=>plugin.mcpIds.includes(m.id)&&m.ownerPluginId===plugin.id&&m.enabled)
   .map(m=>({...m,allowed:m.tools.filter(t=>grants.some(g=>g.mcpId===m.id&&g.configVersion===m.configVersion&&g.capabilityName===t.name))})):[];
 const pluginSkills=plugin?state.skills.filter(s=>plugin.skillIds.includes(s.id)&&s.enabled&&s.ownerPluginId===plugin.id):[];
 const hasComponent=!!pluginSkill||Object.values(pluginTools).some(names=>names.length);

 async function submitPlugin(){
   if(!permitted()||!plugin)throw new InputError('插件已停用或移除。');
   const skill=pluginSkills.find(s=>s.id===pluginSkill);
   if(pluginSkill&&!skill)throw new InputError('所选 Skill 已变化，请重新选择。');
   for(const [serverId,names] of Object.entries(pluginTools)){
     const server=servers.find(m=>m.id===serverId);
     if(names.some(name=>!server?.allowed.some(t=>t.name===name)))throw new InputError('工具授权已变化，请重新选择。');
   }
   let next=withoutPlugin(value,plugin.id);
   const added:PluginRef={id:plugin.id,version:plugin.version,skillId:pluginSkill&&next.skillRef?.id!==pluginSkill?pluginSkill:null,mcpRefs:[]};
   if(skill){
     const skillRef={id:skill.id,version:skill.version};
     onInvokeSkill?.(skillRef);
     next={...next,skillRef,pluginRefs:compactPlugins((next.pluginRefs??[]).map(p=>({...p,skillId:p.skillId===skill.id?null:p.skillId})))};
   }
   for(const server of servers){
     const names=pluginTools[server.id]??[];
     if(!names.length)continue;
     const previous=next.mcpRefs.find(m=>m.id===server.id);
     const introduced=names.filter(name=>!previous?.capabilityNames.includes(name));
     if(introduced.length)added.mcpRefs.push({id:server.id,configVersion:server.configVersion,capabilityNames:introduced});
     const capabilityNames=[...new Set([...(previous?.capabilityNames??[]),...names])];
     next={...next,mcpRefs:[...next.mcpRefs.filter(m=>m.id!==server.id),{id:server.id,configVersion:server.configVersion,capabilityNames}]};
   }
   onChange({...next,pluginRefs:compactPlugins([...(next.pluginRefs??[]),added])});
 }
 const chips:{key:string;label:string;icon:IconName;remove:()=>void}[]=[];

 for(const ref of value.conversationRefs??[])chips.push({key:'chat'+ref.id,label:state.conversations.find(c=>c.id===ref.id)?.title??'引用聊天已移除',icon:contextIcons.conversation,remove:()=>onChange({...value,conversationRefs:value.conversationRefs?.filter(v=>v.id!==ref.id)})});
 for(const ref of value.pluginRefs??[])chips.push({key:'plugin'+ref.id,label:state.plugins.find(p=>p.id===ref.id)?.name??'插件已移除',icon:contextIcons.plugin,remove:()=>onChange(withoutPlugin(value,ref.id))});
 if(value.skillRef&&!value.pluginRefs?.some(p=>p.skillId===value.skillRef?.id))chips.push({key:'skill'+value.skillRef.id,label:catalog.find(s=>s.id===value.skillRef?.id)?.name??'Skill 已移除',icon:contextIcons.skill,remove:()=>onChange({...value,skillRef:null})});
 for(const id of value.taskIds)chips.push({key:'task'+id,label:state.tasks.find(t=>t.id===id)?.title??'待办已移除',icon:contextIcons.task,remove:()=>onChange({...value,taskIds:value.taskIds.filter(t=>t!==id)})});
 for(const ref of value.knowledgeRefs)chips.push({key:'knowledge'+ref.id,label:state.knowledge.find(k=>k.id===ref.id)?.name??'资料已移除',icon:'library-big',remove:()=>onChange({...value,knowledgeRefs:value.knowledgeRefs.filter(k=>k.id!==ref.id)})});
 for(const ref of value.mcpRefs)for(const name of ref.capabilityNames){
  if(value.pluginRefs?.some(p=>p.mcpRefs.some(m=>m.id===ref.id&&m.capabilityNames.includes(name))))continue;
  chips.push({key:JSON.stringify(['mcp',ref.id,name]),label:`${state.mcpServers.find(m=>m.id===ref.id)?.name??'MCP 已移除'} · ${name}`,icon:contextIcons.mcp,remove:()=>onChange({...value,mcpRefs:value.mcpRefs.map(m=>m.id===ref.id?{...m,capabilityNames:m.capabilityNames.filter(n=>n!==name)}:m).filter(m=>m.capabilityNames.length)})});
 }
 const matchesDescription=(component:{name:string;description:string;descriptionZh?:string})=>[component.name,component.description,component.descriptionZh??''].some(text=>text.toLowerCase().includes(query.toLowerCase()));
 const tasks=panel==='tasks'?state.tasks.filter(item=>!item.deletedAt&&item.projectId===owner.projectId&&
   [item.title,item.notes,taskCalendarDate(item)].some(text=>text.toLowerCase().includes(query.trim().toLowerCase())))
   .sort((a,b)=>Number(taskCalendarDate(b)===homeDate)-Number(taskCalendarDate(a)===homeDate)||
     Number(a.completed)-Number(b.completed)||taskCalendarDate(b).localeCompare(taskCalendarDate(a))):[];
 const skills=catalog.filter(s=>s.enabled&&s.ownerPluginId===null&&matchesDescription(s));
 const plugins=state.plugins.filter(p=>p.enabled&&matchesDescription(p));
 return <>
 <div className="context-controls" data-context-panel={panel ?? undefined}>
 <Menu position="top-start" withinPortal><Menu.Target><UnstyledButton type="button" className="composer-context" aria-label="添加上下文" disabled={disabled}><Icon name="plus"/></UnstyledButton></Menu.Target><Menu.Dropdown className="chat-action-menu">
 {componentActions&&<Menu.Item leftSection={<Icon name="folder" size="md"/>} onClick={()=>{if(permitted())componentActions.choose();}}>选择本地材料</Menu.Item>}
 <Menu.Item leftSection={<Icon name={contextIcons.attach} size="md"/>} onClick={()=>{if(permitted())onUpload();}}>上传附件</Menu.Item>
 {!management&&onReference&&globalThis.window?.workday?.desktop&&<Menu.Item leftSection={<Icon name="browser-window" size="md"/>} onClick={()=>{if(permitted())onReference();}}>引用应用窗口</Menu.Item>}
 <Menu.Item leftSection={<Icon name={contextIcons.conversation} size="md"/>} onClick={()=>open('conversations')}>选择对话</Menu.Item>
 {!management&&<>
   <Menu.Item leftSection={<Icon name={contextIcons.task} size="md"/>} onClick={()=>open('tasks')}>选择待办</Menu.Item>
   <Menu.Item leftSection={<Icon name={contextIcons.skill} size="md"/>} onClick={()=>open('skills')}>Skill</Menu.Item>
   <Menu.Item leftSection={<Icon name={contextIcons.plugin} size="md"/>} onClick={()=>open('plugins')}>插件</Menu.Item>
 </>}
 {componentActions&&<><Menu.Divider/><Menu.Item leftSection={<Icon name="square" size="md"/>} onClick={()=>{if(permitted())componentActions.end();}}>结束管理</Menu.Item></>}
 </Menu.Dropdown></Menu>
 </div>
 {(history||chips.length>0)&&<div className="context-chips" aria-label="已选上下文">
   {history&&<Hint label={`本次向「${history.to}」带入「${history.from}」最近的提问与完整回复，最多 20 条。`}>
     <UnstyledButton type="button" className="context-chip" aria-pressed={history.pressed} disabled={history.disabled} onClick={history.onToggle}>带入此前对话</UnstyledButton>
   </Hint>}
   {chips.map(chip=><span className="context-chip" key={chip.key}><Icon name={chip.icon} size="sm"/><Hint label={chip.label}><span className="context-chip-label">{chip.label}</span></Hint><ActionIcon variant="subtle" type="button" size="var(--size-actionSmall)" aria-label={`移除上下文 ${chip.label}`} disabled={disabled} onClick={chip.remove}><Icon name="x" size="xs"/></ActionIcon></span>)}
 </div>}
 {panel&&<Modal title={panel==='tasks'?'选择待办':panel==='conversations'?'选择对话':panel==='skills'?'选择 Skill':'选择插件组件'} onClose={()=>{check.current++;setPanel(null);}} wide
   closeLabel={panel==='plugins'?'取消':'完成'}
   submit="添加所选组件" onSubmit={panel==='plugins'?submitPlugin:undefined}
   submitDisabled={disabled||!plugin||!hasComponent}>
 <fieldset disabled={disabled} className="context-picker-fields"><TextInput autoFocus aria-label="搜索上下文" placeholder={panel==='tasks'?'搜索待办标题、备注或日期':panel==='conversations'?'搜索对话标题':'搜索名称或描述'} value={query} onChange={e=>setQuery(e.target.value)}/>
 {error&&<p className="error" role="alert">{error}</p>}
 {panel==='tasks'&&<div className="task-scope-actions">
   <span>{state.projects.find(project=>project.id===owner.projectId)?.name??'不在项目中'} · {value.taskIds.length?'仅选中 '+value.taskIds.length+' 项':value.calendarTasks?'全天只读参考':'未选择待办'}</span>
   {!!value.taskIds.length&&<Button size="compact-sm" type="button" variant="subtle" onClick={()=>onChange({...value,taskIds:[],calendarTasks:false})}>清空选择</Button>}
   {homeDate&&!value.calendarTasks&&<Button size="compact-sm" type="button" variant="subtle" onClick={()=>{onChange({...value,taskIds:[],date:homeDate,calendarTasks:true});setPanel(null);}}>总结全天</Button>}
 </div>}
 <div className="context-choices">
 {panel==='tasks'&&<>
   <p className="muted">只显示当前项目的待办。选择后仅引用勾选项。{homeDate&&'总结全天会引用当天所有项目的待办和备注，包括已完成事项。'}</p>
   {tasks.map(task=><Checkbox className="context-task-row" key={task.id}
     label={<>{task.title}<small>{taskCalendarDate(task)} · {task.priority} · {task.completed?'已完成':'待办'}</small></>}
     checked={value.taskIds.includes(task.id)}
     onChange={event=>{
       if(!permitted())return;
       try{onChange(selectTask(value,task.id,event.target.checked));setError('');}
       catch(error){setError(error instanceof Error?error.message:String(error));}
     }}/>)}
   {!tasks.length&&<p className="muted">{query?'没有匹配的待办。':'当前项目没有待办。'}</p>}
 </>}
 {panel==='conversations'&&<>
   <p className="muted">最近 50 个可引用的匹配聊天，搜索标题可定位更多。</p>
   {references.map(ref=><div className="context-choice" key={ref.id}>
     <Checkbox label={<><strong>{ref.title}</strong><small>{ref.projectName}</small></>}
       checked={!!value.conversationRefs?.some(v=>v.id===ref.id)} disabled={checking}
       onChange={event=>void toggleReference(ref,event.target.checked)}/>
     <details><summary>预览文本</summary><pre>{ref.preview}</pre></details>
   </div>)}
   {loading&&<p className="muted" role="status">正在搜索对话…</p>}
   {!loading&&!error&&!references.length&&<p className="muted">没有可引用的完整对话。仅支持未归档、无生成中请求且不超过 30000 字的最近 20 条文本。</p>}
 </>}
 {panel==='skills'&&<>{value.skillRef&&<p className="muted">选择另一项将替换当前 Skill；一次使用一个。</p>}{skills.map(skill=><Hint key={skill.id} label={[skill.name,componentDescription(skill)].filter(Boolean).join("\n")} interactive><UnstyledButton className="context-choice context-choice-button" onClick={()=>{if(!permitted())return;onInvokeSkill?.({id:skill.id,version:skill.version});onChange(addContextReference(value,{kind:'skill',id:skill.id,version:skill.version}));setPanel(null);}}><Icon name={contextIcons.skill}/><span><strong>{skill.name}</strong><small>{skill.installation?'已安装指令与资源，依赖未验证 · ':''}{componentDescription(skill)||`v${skill.version}`}</small></span>{value.skillRef?.id===skill.id&&<Icon name="check" size="sm"/>}</UnstyledButton></Hint>)}{!skills.length&&<p className="muted">暂无启用的 Skill</p>}</>}
 {panel==='plugins'&&<>
   {plugins.map(p=><Hint key={p.id} label={[p.name,componentDescription(p)].filter(Boolean).join("\n")} interactive>
     <UnstyledButton type="button" className={`context-choice context-choice-button ${selectedPlugin===p.id?'selected':''}`}
       onClick={()=>{setSelectedPlugin(p.id);setPluginSkill(null);setPluginTools({});}}>
       <Icon name={contextIcons.plugin}/><span><strong>{p.name}</strong><small>{componentDescription(p)||`v${p.packageVersion}`}</small></span><Icon name="chevron-right" size="sm"/>
     </UnstyledButton>
   </Hint>)}
   {!plugins.length&&<p className="muted">暂无启用的插件</p>}
   {plugin&&<div className="context-plugin-components">
     <strong>{plugin.name} · 选择具体组件</strong>
     {pluginSkills.map(s=><Checkbox key={s.id}
       label={`${s.name} · 依赖未验证${value.skillRef&&value.skillRef.id!==s.id?'（替换当前 Skill）':''}`}
       checked={pluginSkill===s.id} onChange={e=>setPluginSkill(e.target.checked?s.id:null)}/>)}
     {servers.map(m=><div key={m.id}>{m.allowed.map(t=><Checkbox key={t.name} label={`${m.name} · ${t.name}`}
       checked={pluginTools[m.id]?.includes(t.name)??false}
       onChange={e=>setPluginTools({...pluginTools,[m.id]:e.target.checked?[...(pluginTools[m.id]??[]),t.name]:(pluginTools[m.id]??[]).filter(n=>n!==t.name)})}/>)}</div>)}
     {!servers.some(m=>m.allowed.length)&&plugin.mcpIds.length>0&&<p className="muted">此聊天暂无已授权的插件 MCP 能力。
       <UnstyledButton type="button" className="context-config-link"
         onClick={()=>{preparePluginManagement(plugin.id,owner.conversationId);setPanel(null);go('插件');}}>前往插件页配置</UnstyledButton>
     </p>}
   </div>}
 </>}
 </div></fieldset>
 </Modal>}
 </>;
}
