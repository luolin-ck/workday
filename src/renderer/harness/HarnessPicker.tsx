import {useEffect,useRef,useState} from 'react';
import { BUILTIN_HARNESS_IDS, type HarnessRef, type HarnessDefinition } from '../../shared/cowork';
import {isComfy, type ComfyFlow} from '../../shared/comfy';
import { Dropdown, useApp, type DropdownWidth } from '../shared/ui';

export const harnessValue = (ref: HarnessRef | null | undefined) => ref ? JSON.stringify([ref.id, ref.version, ref.hash]) : '';
export function harnessOptions(definitions: HarnessDefinition[], value: HarnessRef | null) {
  return definitions.filter(item => !item.archived && item.id !== BUILTIN_HARNESS_IDS.iteration).flatMap(item => {
    // Only show an older built-in version when this conversation or schedule is pinned to it.
    const versions = item.id === BUILTIN_HARNESS_IDS.standard || item.id === BUILTIN_HARNESS_IDS.adversarial
      ? item.versions.filter(version => version === item.versions.at(-1)
        || (value?.id === item.id && value.version === version.version && value.hash === version.hash)).reverse()
      : item.versions;
    return versions.map(version => ({
      value: harnessValue({ id: item.id, version: version.version, hash: version.hash }),
      label: item.source==='global'||item.source==='project'?`${item.name} · ${item.source==='project'?'项目文件':'全局文件'}`:`${item.name} · v${version.version}`
    }));
  });
}
export function selectedFlow(items:ComfyFlow[] | undefined,ref?:HarnessRef|null) {
  if (!isComfy(ref)) return;
  return items?.find(item=>item.ref.version===ref.version&&item.ref.hash===ref.hash);
}
export function flowPromptHint(flow:ComfyFlow|undefined) {
  if(!flow)return '工作流不可用，请重新选择';
  if(flow.builtin)return '输入文字生成对应色卡，无需模型';
  return flow.usesPrompt?'输入文字替换工作流里的 {{prompt}}':'输入运行备注，工作流将使用原有参数';
}
export function HarnessPicker({ value, onChange, disabled, simple = true, width = 'fill', id, projectId=null }: {
  value: HarnessRef | null; onChange: (ref: HarnessRef | null) => void; disabled?: boolean; simple?: boolean; width?: DropdownWidth; id?: string;projectId?:string|null;
}) {
  const { state,call,report } = useApp();const latest=useRef({call,report});latest.current={call,report};
  const [catalog,setCatalog]=useState<{scope:string|null;items:HarnessDefinition[]}>({scope:null,items:state.harnesses??[]});
  const revision=JSON.stringify(state.harnesses?.map(h=>[h.id,h.version,h.archived]));
  useEffect(()=>{let live=true;void latest.current.call('harness.list',{projectId}).then(items=>{if(live)setCatalog({scope:projectId,items});}).catch(e=>{if(live){setCatalog({scope:projectId,items:[]});latest.current.report(e.message);}});return()=>{live=false;};},[projectId,revision]);
  const definitions = catalog.scope===projectId?catalog.items:[];
  const available = harnessOptions(definitions, value);
  const flows=state.comfyWorkflows??[];
  const variants=new Map<string,number>();
  for(const flow of flows)variants.set(flow.name,(variants.get(flow.name)??0)+1);
  const comfy=flows.map(({name,ref})=>({
    value:harnessValue(ref),label:variants.get(name)!>1?`${name} · ${ref.hash.slice(0,8)}`:name
  }));
  const current = harnessValue(value);
  const unavailable=current&&![...available,...comfy].some(item=>item.value===current);
  return <Dropdown id={id} width={width} className="harness-picker" aria-label="选择工作流" value={current || null} disabled={disabled}
    classNames={{dropdown:'dropdown-menu workflow-menu'}}
    allowDeselect={false} placeholder={simple ? '普通聊天' : '选择工作流'}
    checkIconPosition="right" maxDropdownHeight="var(--size-modelMenuMaxHeight)"
    comboboxProps={{ width: 'max-content', position: 'bottom-start' }}
    onChange={next => {
      if (!next) { onChange(null); return; }
      const [id, version, hash] = JSON.parse(next) as [string, number, string]; onChange({ id, version, hash });
    }}
    data={[
      ...(simple ? [{ value: '', label: '普通聊天' }] : []),
      ...(unavailable ? [{ value: current, label: '已绑定版本（不可用）', disabled: true }] : []),
      ...(comfy.length ? [{group:'ComfyUI',items:comfy}] : []),
      ...(available.length ? [{group:'对话工作流',items:available}] : [])
    ]} />;
}
