import {useEffect,useRef,useState} from 'react';
import type { HarnessRef,HarnessDefinition } from '../../shared/cowork';
import { Dropdown, useApp, type DropdownWidth } from '../shared/ui';

export const harnessValue = (ref: HarnessRef | null | undefined) => ref ? JSON.stringify([ref.id, ref.version, ref.hash]) : '';
export function HarnessPicker({ value, onChange, disabled, simple = true, width = 'fill', id, projectId=null }: {
  value: HarnessRef | null; onChange: (ref: HarnessRef | null) => void; disabled?: boolean; simple?: boolean; width?: DropdownWidth; id?: string;projectId?:string|null;
}) {
  const { state,call,report } = useApp();const latest=useRef({call,report});latest.current={call,report};
  const [catalog,setCatalog]=useState<{scope:string|null;items:HarnessDefinition[]}>({scope:null,items:state.harnesses??[]});
  const revision=JSON.stringify(state.harnesses?.map(h=>[h.id,h.version,h.archived]));
  useEffect(()=>{let live=true;void latest.current.call('harness.list',{projectId}).then(items=>{if(live)setCatalog({scope:projectId,items});}).catch(e=>{if(live){setCatalog({scope:projectId,items:[]});latest.current.report(e.message);}});return()=>{live=false;};},[projectId,revision]);
  const definitions = catalog.scope===projectId?catalog.items:[];
  const available = definitions.filter(item => !item.archived).flatMap(item => item.versions.map(version => ({
    value: harnessValue({ id: item.id, version: version.version, hash: version.hash }),
    label: item.source==='global'||item.source==='project'?`${item.name} · ${item.source==='project'?'项目文件':'全局文件'}`:`${item.name} · v${version.version}`
  })));
  const current = harnessValue(value);
  return <Dropdown id={id} width={width} className="harness-picker" aria-label="选择 Harness" value={current || null} disabled={disabled}
    allowDeselect={false} placeholder={simple ? '普通聊天' : '选择 Harness'}
    checkIconPosition="right" maxDropdownHeight="var(--size-modelMenuMaxHeight)"
    comboboxProps={{ width: 'max-content', position: 'bottom-start' }}
    onChange={next => {
      if (!next) { onChange(null); return; }
      const [id, version, hash] = JSON.parse(next) as [string, number, string]; onChange({ id, version, hash });
    }}
    data={[
      ...(simple ? [{ value: '', label: '普通聊天' }] : []),
      ...(current && !available.some(item => item.value === current) ? [{ value: current, label: '已绑定版本（不可用）', disabled: true }] : []),
      ...available
    ]} />;
}
