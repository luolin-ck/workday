import { ActionIcon } from '@mantine/core';
import type { ComponentMaterial } from '../../shared/types';
import { Icon } from './icons';
import { Hint } from './ui';

export function ComponentMaterials({ materials, disabled, onRemove }: {
  materials: ComponentMaterial[]; disabled: boolean; onRemove: (token: string) => void;
}) {
  if (!materials.length) return null;
  return <div className="component-material-list" aria-label="组件材料">{materials.map(material => <div className="component-material" key={material.token}>
      <details><summary><span>{material.name}</span><small>{material.files.length} 个文件</small></summary><ul>{material.files.map(file => <li key={file.path}><span>{file.path}</span><small>{file.bytes.toLocaleString()} B</small></li>)}</ul></details>
      <Hint label={`移除 ${material.name}`}><ActionIcon type="button" aria-label={`移除材料 ${material.name}`} disabled={disabled}
        onClick={() => onRemove(material.token)}><Icon name="x" size="sm"/></ActionIcon></Hint>
    </div>)}</div>;
}
