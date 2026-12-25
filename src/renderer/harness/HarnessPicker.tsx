import {useEffect,useRef,useState} from 'react';
import { BUILTIN_HARNESS_IDS, type HarnessRef, type HarnessDefinition } from '../../shared/cowork';
import { Dropdown, useApp, type DropdownWidth } from '../shared/ui';

export const harnessValue = (ref: HarnessRef | null | undefined) => ref ? JSON.stringify([ref.id, ref.version, ref.hash]) : '';
export function currentSelection(definitions: HarnessDefinition[] | undefined, value: HarnessRef | null, saved?: HarnessRef) {
  if (!value) return null;
  // The host already resolved verified saved references. Don't repair unknown hashes in the UI.
  if (saved && saved.id === value.id && saved.version === value.version && saved.hash === value.hash) return value;
  const item = definitions?.find(d => d.id === value.id && !d.archived);
  const published = item?.versions.at(-1);
  // A file change requires a fresh selection. Only follow newer local publications.
  if (!item || item.source === 'project' || item.source === 'global' || !published || published.version <= value.version) return value;
  return { id: item.id, version: published.version, hash: published.hash };
}

export function harnessOptions(definitions: HarnessDefinition[]) {
  return definitions.flatMap(item => {
    const version = item.versions.at(-1);
    if (!version || item.archived || item.id === BUILTIN_HARNESS_IDS.iteration || item.id === BUILTIN_HARNESS_IDS.knowledge) return [];
    return [{
      value: harnessValue({ id: item.id, version: version.version, hash: version.hash }),
      label: item.source==='global'||item.source==='project'?`${item.name} · ${item.source==='project'?'项目文件':'全局文件'}`:`${item.name} · v${version.version}`
    }];
  });
}
export function HarnessPicker({ value, onChange, onDiscover, disabled, simple = true, width = 'fill', id, projectId=null }: {
  onDiscover?:()=>void; value: HarnessRef | null; onChange: (ref: HarnessRef | null) => void; disabled?: boolean; simple?: boolean; width?: DropdownWidth; id?: string;projectId?:string|null;
}) {
  const { state,call,report } = useApp();const latest=useRef({call,report});latest.current={call,report};
  const [catalog,setCatalog]=useState<{scope:string|null;items:HarnessDefinition[]}>({scope:null,items:state.harnesses??[]});
  const revision=JSON.stringify(state.harnesses?.map(h=>[h.id,h.version,h.archived]));
  useEffect(()=>{let live=true;void latest.current.call('harness.list',{projectId}).then(items=>{if(live)setCatalog({scope:projectId,items});}).catch(e=>{if(live){setCatalog({scope:projectId,items:[]});latest.current.report(e.message);}});return()=>{live=false;};},[projectId,revision]);
  const definitions = catalog.scope===projectId?catalog.items:[];
  const available = harnessOptions(definitions);
  const current = harnessValue(value);
  const unavailable=current&&!available.some(item=>item.value===current);
  return <Dropdown id={id} width={width} className="harness-picker" aria-label="选择工作流" value={current || null} disabled={disabled}
    classNames={{dropdown:'dropdown-menu workflow-menu'}}
    allowDeselect={false} placeholder={simple ? '普通聊天' : '选择工作流'}
    checkIconPosition="right" maxDropdownHeight="var(--size-modelMenuMaxHeight)"
    comboboxProps={{ width: 'max-content', position: 'bottom-start' }}
    onChange={next => {
      if (next==='discover') { onDiscover?.(); return; }
      if (!next) { onChange(null); return; }
      const [id, version, hash] = JSON.parse(next) as [string, number, string]; onChange({ id, version, hash });
    }}
    data={[
      ...(onDiscover ? [{value:'discover',label:'查找工作流…'}] : []),
      ...(simple ? [{ value: '', label: '普通聊天' }] : []),
      ...(unavailable ? [{ value: current, label: '工作流不可用', disabled: true }] : []),
      ...(available.length ? [{group:'对话工作流',items:available}] : [])
    ]} />;
}
