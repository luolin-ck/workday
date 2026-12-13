import {createHash, randomInt, randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {ComfyImage} from '../../shared/comfy';
import {transportFetch} from '../network';
import {AppError, requireThat} from '../validation';
import type {ComfyFlows} from './flows';

type Workflow = ReturnType<ComfyFlows['get']>;
const maxJson = 4 * 1024 * 1024;
const maxImage = 20 * 1024 * 1024;
const invalid = 'ComfyUI 响应格式无效，请检查本机服务';
const record = (value:unknown):value is Record<string,unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function localBase(base:string) {
  requireThat(/^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d{1,5})?$/.test(base),
    '请使用本机 ComfyUI HTTP 地址');
  try { return new URL(base.replace('localhost','127.0.0.1')).origin; }
  catch { throw new AppError('INVALID', '本机 ComfyUI 端口无效'); }
}

function failure(error:unknown, signal:AbortSignal) {
  if (signal.aborted) return new AppError('CANCELLED', 'ComfyUI 工作流已取消');
  if (error instanceof AppError) return error;
  if (error instanceof Error && error.name === 'TimeoutError') return new AppError('TIMEOUT', 'ComfyUI 响应超时，请检查本机队列');
  return new AppError('COMFY_OFFLINE', '无法连接本机 ComfyUI，请检查服务和端口');
}

async function request(base:string, route:string, signal:AbortSignal, payload?:unknown, image=false) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  deadline.throwIfAborted();
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  requireThat(!body || Buffer.byteLength(body) <= maxJson, '工作流和输入内容过大', 'LIMIT');
  const options:RequestInit = body ? {method:'POST', headers:{'content-type':'application/json'}, body} : {};
  const response = await transportFetch(base+route, {...options, signal:deadline}, url => new URL(url));
  return readComfyResponse(response,deadline,route,image);
}

export async function readComfyResponse(response:Response, deadline:AbortSignal, route:string, image=false) {
  const limit = image ? maxImage : maxJson;
  const reader = response.body?.getReader();
  try {
    requireThat(response.ok, route === '/prompt' && response.status === 400 ?
      'ComfyUI 工作流校验失败，请检查所需模型、节点和输入参数' : 'ComfyUI 请求失败（HTTP '+response.status+'）', 'COMFY_HTTP');
    if (image) requireThat(/^image\/(png|jpeg|webp|gif)\b/i.test(response.headers.get('content-type') ?? ''), 'ComfyUI 未返回支持的图片格式');
    const tooLarge = image ? 'ComfyUI 输出图片超过 20 MB' : 'ComfyUI 响应过大';
    requireThat(Number(response.headers.get('content-length')) <= limit, tooLarge, 'LIMIT');
    const chunks:Uint8Array[] = [];
    let size = 0;
    while (reader) {
      deadline.throwIfAborted();
      const chunk = await reader.read();
      deadline.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      requireThat(size <= limit, tooLarge, 'LIMIT');
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

async function json(base:string, route:string, signal:AbortSignal, payload?:unknown) {
  const data = await request(base, route, signal, payload);
  let result:unknown;
  try { result = JSON.parse(data.toString('utf8')); }
  catch { throw new AppError('COMFY_PROTOCOL', invalid); }
  requireThat(record(result), invalid, 'COMFY_PROTOCOL');
  return result;
}

function imageRef(value:unknown):ComfyImage {
  const message = 'ComfyUI 返回的图片路径无效';
  requireThat(record(value), message);
  const {filename, type, subfolder = ''} = value;
  const component = (part:string) => !!part && part.length <= 255 && part !== '.' && part !== '..' && !/[\\/:\x00-\x1f]/.test(part);
  requireThat(typeof filename === 'string' && component(filename) && (type === 'output' || type === 'temp') &&
    typeof subfolder === 'string' && subfolder.length < 1024 && (!subfolder || subfolder.split('/').every(component)), message);
  return {filename, type, subfolder};
}

export async function readComfyImage(base:string, image:ComfyImage, signal:AbortSignal):Promise<Buffer> {
  const query = new URLSearchParams({...imageRef(image)});
  try {
    const data = await request(localBase(base), '/view?'+query, signal, undefined, true);
    requireThat(data.length, 'ComfyUI 输出图片为空');
    return data;
  } catch (error) { throw failure(error, signal); }
}

function prepare(workflow:Workflow, prompt:string) {
  const graph = structuredClone(workflow.graph);
  if (workflow.flow.builtin) {
    const color = createHash('sha256').update(prompt).digest('hex').slice(0,6);
    graph['1'].inputs.color = parseInt(color,16);
    return {graph, color};
  }
  const seed = randomInt(2**32);
  // Bound expansion before substituting repeated placeholders. Do not rewrite links or metadata.
  const bytes = Buffer.byteLength(prompt);
  let remaining = maxJson;
  for (const node of Object.values(graph)) {
    for (const [key,value] of Object.entries(node.inputs)) {
      if (typeof value !== 'string') continue;
      node.inputs[key] = value === '{{seed}}' ? seed : value.replace(/{{prompt}}|{{seed}}/g, token => {
        if (token === '{{seed}}') return String(seed);
        remaining -= bytes;
        requireThat(remaining >= 0, '工作流和输入内容过大', 'LIMIT');
        return prompt;
      });
    }
  }
  return {graph};
}

function output(entry:unknown, color?:string) {
  requireThat(record(entry), invalid);
  const status = entry.status;
  if (record(status) && (status.status_str === 'error' || status.completed === false)) {
    throw new AppError('COMFY_FAILED', 'ComfyUI 工作流执行失败，请在本机队列中检查节点和模型');
  }
  requireThat(record(entry.outputs), invalid);
  const images:ComfyImage[] = [], text:string[] = [];
  for (const node of Object.values(entry.outputs)) {
    if (!record(node)) continue;
    if (Array.isArray(node.images)) {
      for (const item of node.images) {
        if (images.length === 6) break;
        images.push(imageRef(item));
      }
    }
    for (const part of Array.isArray(node.text) ? node.text : [node.text]) {
      if (typeof part === 'string' && part.trim()) text.push(part);
    }
  }
  if (color && images.length) text.push('文字色卡 #'+color.toUpperCase());
  const fallback = images.length ? 'ComfyUI 已生成 '+images.length+' 张图片。' : '工作流已完成，没有可展示的图片或文字。';
  return {text:text.join('\n').slice(0,30000) || fallback, images};
}

async function cancel(base:string, id:string, scoped:boolean) {
  const signal = AbortSignal.timeout(2000);
  // Older backends ignore interrupt bodies and would stop somebody else's running job.
  await request(base, '/queue', signal, {delete:[id]}).catch(() => {});
  if (scoped) await request(base, '/interrupt', signal, {prompt_id:id}).catch(() => {});
}

export async function runComfy(base:string, workflow:Workflow, prompt:string, signal:AbortSignal):Promise<{text:string; images:ComfyImage[]}> {
  const origin = localBase(base);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20*60_000)]);
  const requested = randomUUID();
  let id:string|undefined;
  try {
    deadline.throwIfAborted();
    const {graph, color} = prepare(workflow, prompt);
    const queued = await json(origin, '/prompt', deadline, {prompt:graph, prompt_id:requested, client_id:randomUUID()});
    requireThat(typeof queued.prompt_id === 'string' && /^[\w-]{1,128}$/.test(queued.prompt_id), invalid);
    id = queued.prompt_id;
    for (;;) {
      const history = await json(origin, '/history/'+id, deadline);
      if (Object.hasOwn(history, id)) return output(history[id], color);
      await delay(600, undefined, {signal:deadline});
    }
  } catch (error) {
    if (deadline.aborted && id) await cancel(origin, id, id === requested);
    throw failure(deadline.aborted ? deadline.reason : error, signal);
  }
}
