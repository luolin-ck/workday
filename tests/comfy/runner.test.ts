import {afterEach, expect, it, vi} from 'vitest';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ComfyFlows} from '../../src/main/comfy/flows';
import {readComfyImage, runComfy} from '../../src/main/comfy/runner';

const roots:string[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workday-comfy-'));
  roots.push(root);
  return {root, flows: new ComfyFlows(root)};
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) fs.rmSync(root, {force:true, recursive:true});
});
const graph = {
  '1': {class_type:'Text', inputs:{text:'描述 {{prompt}}', seed:'{{seed}}', fixed:51}, _meta:{title:'{{prompt}}'}},
  '2': {class_type:'Show', inputs:{source:['1', 0], suffix:'编号 {{seed}}'}}
};
const base = 'http://127.0.0.1:8188';
const image = {filename:'结果 & #.png', type:'output' as const, subfolder:'示例/23'};
const signal = new AbortController().signal;
const digest = (value:string) => createHash('sha256').update(value).digest('hex');

it('pins the name and graph across restarts, duplicate imports, edits and removal', () => {
  const {root, flows} = fixture();
  const first = flows.add(' 示例 ', graph);
  expect(first).toMatchObject({name:'示例', builtin:false, usesPrompt:true, ref:{version:1, hash:digest(JSON.stringify({name:'示例', graph}))}});
  expect(flows.add('示例', graph)).toEqual(first);
  const other = flows.add('示例', {'1':{class_type:'Preview', inputs:{}, _meta:{title:'{{prompt}}'}}});
  expect(other.usesPrompt).toBe(false);
  const reopened = new ComfyFlows(root);
  expect(reopened.list()).toHaveLength(3);
  expect(reopened.get(first.ref)).toEqual({flow:first, graph});
  expect(() => reopened.get({...other.ref, version:2})).toThrow();
  expect(() => reopened.remove({...first.ref, hash:'../outside'})).toThrow();
  reopened.remove(first.ref);
  expect(() => reopened.get(first.ref)).toThrow(/不存在|已移除/);
  expect(reopened.get(other.ref).flow).toEqual(other);
  expect(() => reopened.remove(reopened.list().find(row => row.builtin)!.ref)).toThrow(/内置/);
});

it('rejects canvas exports, invalid node definitions, missing links and oversized graphs', () => {
  const {flows} = fixture();
  for (const data of [{nodes:[], links:[]}, {}, [], {'1':{class_type:'A',inputs:[]}}, {'2':graph['2']}]) {
    expect(() => flows.add('示例', data)).toThrow(/API/);
  }
  expect(() => flows.add('示例', {'1':{class_type:'Text',inputs:{text:'t'.repeat(3*1024*1024)}}})).toThrow(/大小|超过/);
});

it('never silently runs a changed graph or follows a symlink with an old reference', () => {
  const {flows, root} = fixture();
  const {ref} = flows.add('示例', graph);
  const file = path.join(root, 'comfy-workflows', ref.hash+'.json');
  const original = path.join(root,'original');
  fs.renameSync(file, original);
  fs.writeFileSync(file, JSON.stringify({name:'已更改', graph}));
  expect(() => flows.get(ref)).toThrow();
  fs.unlinkSync(file);
  fs.symlinkSync(original, file);
  expect(() => flows.get(ref)).toThrow();
  expect(flows.list().map(row => row.builtin)).toEqual([true]);
});

function server(reply:(route:string, body:any) => Response) {
  const requests:{route:string; body:any}[] = [];
  vi.stubGlobal('fetch', async (url:string, init:RequestInit) => {
    expect(init.redirect).toBe('error');
    expect(String(url).startsWith(base+'/')).toBe(true);
    const route = String(url).slice(base.length);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({route, body});
    return reply(route, body);
  });
  return requests;
}

it('submits a model-free text swatch and reads only its own history result', async () => {
  const {flows} = fixture();
  const sample = flows.list()[0];
  expect(sample).toMatchObject({builtin:true, usesPrompt:true});
  const requests = server(route => route === '/prompt' ? Response.json({prompt_id:'job'}) :
    Response.json({job:{outputs:{'2':{images:[image]}}}, foreign:{outputs:{'2':{text:['other']}}}}));
  const result = await runComfy(base, flows.get(sample.ref), '青色', signal);
  expect(requests.map(r => r.route)).toEqual(['/prompt','/history/job']);
  expect(requests[0].body.prompt).toMatchObject({
    '1':{class_type:'EmptyImage', inputs:{batch_size:1, color:parseInt(digest('青色').slice(0,6),16)}},
    '2':{class_type:'SaveImage', inputs:{images:['1',0]}}
  });
  expect(result.images).toEqual([image]);
  expect(result.text.toLowerCase()).toContain('#'+digest('青色').slice(0,6));
  expect(result.text).not.toContain('other');
});

it('substitutes only input values once, shares a numeric seed and preserves links and the original graph', async () => {
  const {flows} = fixture();
  const workflow = flows.get(flows.add('示例',graph).ref);
  const requests = server(route => route === '/prompt' ? Response.json({prompt_id:'job'}) :
    Response.json({job:{outputs:{'2':{text:['完成']}}}}));
  const result = await runComfy(base, workflow, '$& {{seed}}', signal);
  const sent = requests[0].body.prompt, seed = sent['1'].inputs.seed;
  expect(Number.isSafeInteger(seed)).toBe(true);
  expect(sent['1']).toMatchObject({inputs:{text:'描述 $& {{seed}}', fixed:51}, _meta:{title:'{{prompt}}'}});
  expect(sent['2'].inputs).toEqual({source:['1',0], suffix:'编号 '+seed});
  expect(workflow.graph).toEqual(graph);
  expect(result).toEqual({text:'完成', images:[]});
});

it.each([true, false])('cancels only this job when scoped interrupts are supported = %s', async supported => {
  const {flows} = fixture();
  const controller = new AbortController();
  let id = '';
  const requests = server((route, body) => {
    if (route === '/prompt') {
      id = supported ? body.prompt_id : 'other-server-assigned-id';
      return Response.json({prompt_id:id});
    }
    if (route.startsWith('/history/')) controller.abort();
    return Response.json({});
  });
  await expect(runComfy(base, flows.get(flows.list()[0].ref), '', controller.signal)).rejects.toMatchObject({code:'CANCELLED'});
  expect(id).toBeTruthy();
  expect(requests.slice(2)).toEqual([{route:'/queue', body:{delete:[id]}}, ...(supported ? [{route:'/interrupt', body:{prompt_id:id}}] : [])]);
});

it('reports validation and execution errors without echoing inputs or retrying the prompt', async () => {
  const {flows} = fixture(), workflow = flows.get(flows.list()[0].ref);
  const requests = server(() => Response.json({error:{message:'sensitive input'}}, {status:400}));
  await expect(runComfy(base, workflow, '', signal)).rejects.toThrow(/校验|节点/);
  expect(requests).toHaveLength(1);
  server(route => route === '/prompt' ? Response.json({prompt_id:'job'}) :
    Response.json({job:{status:{status_str:'error',completed:false,messages:[['execution_error',{exception_message:'sensitive input'}]]},outputs:{}}}));
  await expect(runComfy(base, workflow, '', signal)).rejects.toThrow(/^((?!sensitive).)*失败/);
});

it('rejects unsafe URLs and invalid image paths without network access', async () => {
  const {flows} = fixture();
  const requests = server(() => Response.json({}));
  for (const url of ['http://example.org','http://127.0.0.1@remote.test','http://127.0.0.1:8188/path']) {
    await expect(runComfy(url, flows.get(flows.list()[0].ref), '', signal)).rejects.toThrow();
    await expect(readComfyImage(url, image, signal)).rejects.toThrow();
  }
  for (const invalid of [{filename:'../outside.png'},{subfolder:'../test'},{type:'input' as 'output'}]) {
    await expect(readComfyImage(base, {...image,...invalid}, signal)).rejects.toThrow();
  }
  expect(requests).toHaveLength(0);
});

it('encodes output query values and bounds streamed image bodies', async () => {
  const bytes = Buffer.from('89504e470d0a1a0a','hex');
  const requests = server(() => new Response(bytes, {headers:{'content-type':'image/png'}}));
  expect(await readComfyImage(base, image, signal)).toEqual(bytes);
  const url = new URL(requests[0].route, base);
  expect(url.pathname).toBe('/view');
  expect(Object.fromEntries(url.searchParams)).toEqual(image);
  server(() => new Response('unexpected HTML', {headers:{'content-type':'text/html'}}));
  await expect(readComfyImage(base, image, signal)).rejects.toThrow();
  server(() => new Response(new ReadableStream({pull(c){c.enqueue(new Uint8Array(1024*1024));}}),{headers:{'content-type':'image/png'}}));
  await expect(readComfyImage(base, image, signal)).rejects.toThrow(/超过|过大/);
});

it('polls a pending history entry without resubmitting, then keeps at most six output and preview images', async () => {
  const {flows} = fixture(), workflow = flows.get(flows.list()[0].ref);
  const images = Array.from({length:8}, (_, i) => ({...image, filename:i+'.png', type:i % 2 ? 'temp' : 'output'}));
  const requests = server(route => {
    if (route === '/prompt') return Response.json({prompt_id:'job'});
    if (requests.length === 2) return Response.json({});
    return Response.json({job:{outputs:{'1':{images:images.slice(0,3)}, '2':{images:images.slice(3)}}}});
  });
  const result = await runComfy(base, workflow, '测试', signal);
  expect(result.images).toEqual(images.slice(0,6));
  expect(requests.map(r => r.route)).toEqual(['/prompt','/history/job','/history/job']);
});

it('stops offline or pre-cancelled runs and bounds a large request before submitting', async () => {
  const {flows} = fixture();
  const repeated = {'1':{class_type:'Text', inputs:{text:'{{prompt}}'.repeat(200)}}};
  const workflow = flows.get(flows.add('长输入', repeated).ref);
  const requests = server(() => { throw new TypeError('offline'); });
  await expect(runComfy(base, workflow, '', AbortSignal.abort())).rejects.toMatchObject({code:'CANCELLED'});
  await expect(runComfy(base, workflow, 'p'.repeat(30000), signal)).rejects.toMatchObject({code:'LIMIT'});
  expect(requests).toHaveLength(0);
  await expect(runComfy(base, workflow, '', signal)).rejects.toMatchObject({code:'COMFY_OFFLINE'});
  expect(requests).toHaveLength(1);
});

it('times out pending execution and only removes the matching server-issued id', async () => {
  const {flows} = fixture(), workflow = flows.get(flows.list()[0].ref);
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal,'timeout').mockReturnValueOnce(controller.signal);
  try {
    const requests = server(route => {
      if (route === '/prompt') return Response.json({prompt_id:'workday-job'});
      if (route.startsWith('/history/')) controller.abort(new DOMException('Timeout','TimeoutError'));
      return Response.json({});
    });
    await expect(runComfy(base, workflow, '', signal)).rejects.toMatchObject({code:'TIMEOUT'});
    expect(requests.slice(2)).toEqual([{route:'/queue',body:{delete:['workday-job']}}]);
  } finally { timeout.mockRestore(); }
});
