import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {COMFY_WORKFLOW_ID, type ComfyFlow} from '../../shared/comfy';
import type {HarnessRef} from '../../shared/cowork';
import {AppError, requireThat} from '../validation';

const maxBytes = 2 * 1024 * 1024;
const invalid = '请在 ComfyUI 中导出 API 格式的工作流 JSON，普通画布文件不能直接运行';
const missing = '此 ComfyUI 工作流不存在或内容已更改，请重新导入并选择';
const gone = () => new AppError('COMFY_MISSING', missing);
const record = (v:unknown):v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

type Graph = Record<string,{class_type:string; inputs:Record<string,unknown>}>;
function validate(graph:unknown):asserts graph is Graph {
  requireThat(record(graph) && Object.keys(graph).length > 0, invalid);
  for (const [id, node] of Object.entries(graph)) {
    requireThat(id.trim() && record(node) && typeof node.class_type === 'string' &&
      node.class_type.trim() && record(node.inputs), invalid);
    for (const input of Object.values(node.inputs)) {
      // An API link contains the source node identifier and its output slot.
      if (Array.isArray(input)) {
        requireThat(input.length === 2 && typeof input[0] === 'string' && Object.hasOwn(graph, input[0]) &&
          input[0] !== id && Number.isSafeInteger(input[1]) && input[1] >= 0, 'ComfyUI API 工作流的节点连接无效');
      }
    }
  }
}

function describe(name:string, graph:unknown, builtin = false) {
  requireThat(typeof name === 'string' && name.trim() && name.length <= 200 && !/[\x00-\x1f]/.test(name), '请填写有效的工作流名称');
  validate(graph);
  let content:string;
  try { content = JSON.stringify({name, graph}); }
  catch { throw new AppError('INVALID', invalid); }
  requireThat(Buffer.byteLength(content) <= maxBytes, 'ComfyUI 工作流大小不能超过 2 MB', 'LIMIT');
  const hash = createHash('sha256').update(content).digest('hex');
  const usesPrompt = builtin || Object.values(graph).some(node => Object.values(node.inputs)
    .some(input => typeof input === 'string' && input.includes('{{prompt}}')));
  const flow:ComfyFlow = {ref:{id:COMFY_WORKFLOW_ID, version:1, hash}, name, builtin, usesPrompt};
  return {flow, graph, content};
}

const sample = describe('文字色卡', {
  '1': {class_type:'EmptyImage', inputs:{width:512, height:320, batch_size:1, color:0}},
  '2': {class_type:'SaveImage', inputs:{images:['1',0], filename_prefix:'WorkDay/Swatch'}}
}, true);

export class ComfyFlows {
  private readonly root:string;
  // State refreshes are frequent, but only the picker metadata is needed. Never
  // cache an executable graph here: get() verifies the pinned file on each use.
  private catalog=new Map<string,{stamp:string;flow:ComfyFlow}>();
  constructor(directory:string) {
    this.root = path.join(directory, 'comfy-workflows');
  }

  list():ComfyFlow[] {
    const result = [structuredClone(sample.flow)];
    const previous=this.catalog;
    this.catalog=new Map();
    let files:string[];
    try {
      if (!fs.lstatSync(this.root, {throwIfNoEntry:false})?.isDirectory()) return result;
      files=fs.readdirSync(this.root);
    } catch { return result; }
    for (const file of files) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const hash = file.slice(0,64);
      if (hash === sample.flow.ref.hash) continue;
      try {
        const info=fs.lstatSync(path.join(this.root,file),{bigint:true});
        if (!info.isFile() || info.size>maxBytes) continue;
        const stamp=[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join('/');
        const saved=previous.get(hash);
        const flow=saved?.stamp===stamp ? saved.flow : this.get({id:COMFY_WORKFLOW_ID,version:1,hash}).flow;
        this.catalog.set(hash,{stamp,flow});
        result.push(structuredClone(flow));
      } catch { /* One invalid file must not prevent other workflows from loading. */ }
    }
    return result;
  }

  add(name:string, graph:unknown):ComfyFlow {
    const item = describe(name.trim(), graph);
    if (item.flow.ref.hash === sample.flow.ref.hash) return structuredClone(sample.flow);
    const file = path.join(this.root, item.flow.ref.hash+'.json');
    try {
      fs.mkdirSync(this.root, {recursive:true, mode:0o700});
      requireThat(fs.lstatSync(this.root).isDirectory(), '工作流目录无效');
      // An interrupted write must not occupy the immutable digest path. Linking
      // the complete sibling publishes atomically without overwriting a version.
      const temp=path.join(this.root,'.'+randomUUID()+'.tmp');
      const fd=fs.openSync(temp,'wx',0o600);
      try {
        try { fs.writeFileSync(fd,item.content); }
        finally { fs.closeSync(fd); }
        fs.linkSync(temp,file);
      } finally {
        try { fs.unlinkSync(temp); } catch { /* Unpublished temp files are never listed. */ }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return this.get(item.flow.ref).flow;
      throw new AppError('COMFY_WRITE', '工作流保存失败，请检查磁盘空间和目录权限');
    }
    return item.flow;
  }

  get(ref:HarnessRef) {
    requireThat(ref?.id === COMFY_WORKFLOW_ID && ref.version === 1 && /^[a-f0-9]{64}$/.test(ref.hash), missing, 'COMFY_MISSING');
    if (ref.hash === sample.flow.ref.hash) return structuredClone({flow:sample.flow, graph:sample.graph});
    const file = path.join(this.root, ref.hash+'.json');
    try {
      if (!fs.lstatSync(this.root).isDirectory()) throw gone();
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.size > maxBytes) throw gone();
      const data = JSON.parse(fs.readFileSync(file,'utf8'));
      const {flow,graph} = describe(data.name, data.graph);
      if (flow.ref.hash !== ref.hash) throw gone();
      return {flow,graph};
    } catch { throw gone(); }
  }

  remove(ref:HarnessRef):void {
    const {flow} = this.get(ref);
    requireThat(!flow.builtin, '内置工作流不能移除');
    try { fs.unlinkSync(path.join(this.root, flow.ref.hash+'.json')); }
    catch { throw new AppError('COMFY_WRITE', '工作流移除失败，请检查目录权限'); }
  }
}
