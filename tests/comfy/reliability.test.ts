import {afterEach,expect,it,vi} from 'vitest';
import {spawn,type ChildProcess} from 'node:child_process';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {ComfyFlows} from '../../src/main/comfy/flows';
import {ComfyRuntime} from '../../src/main/comfy/runtime';

vi.mock('node:child_process',async importOriginal=>({
  ...await importOriginal<typeof import('node:child_process')>(),spawn:vi.fn()
}));
const roots:string[]=[];
const runtimes:ComfyRuntime[]=[];
function directory(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'workday-comfy-test-'));
  roots.push(root);
  return root;
}
function service(){
  const dir=directory();
  const runtime=new ComfyRuntime(dir);
  runtimes.push(runtime);
  const workflow=runtime.flows.get(runtime.flows.list()[0].ref);
  const child=Object.assign(new EventEmitter(),{kill:vi.fn(),unref:vi.fn()});
  vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcess);
  const install=path.join(dir,'sandbox');
  for(const file of ['ComfyUI/main.py','.venv/bin/python']){
    const target=path.join(install,file);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,'');
  }
  fs.symlinkSync(install,path.join(dir,'comfy-runtime'));
  return {runtime,workflow,child};
}
afterEach(()=>{
  for(const runtime of runtimes.splice(0))runtime.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(spawn).mockReset();
  for(const root of roots.splice(0))fs.rmSync(root,{recursive:true,force:true});
});
const largeGraph={'1':{class_type:'Text',inputs:{text:'x'.repeat(256*1024)}}};

it('refreshes a warm picker without rereading, revalidates changed files and verifies the execution graph',()=>{
  const root=directory(),flows=new ComfyFlows(root);
  const imported=Array.from({length:8},(_,i)=>flows.add('工作流 '+i,largeGraph));
  const cold=new ComfyFlows(root);
  const read=vi.spyOn(fs,'readFileSync');
  const metadata=cold.list();
  expect(metadata).toHaveLength(imported.length+1);
  const initial=read.mock.calls.length;
  metadata[1].name='mutated';
  metadata[1].ref.hash='bogus';
  const before=performance.now();
  for(let i=0;i<10;i++)expect(cold.list()).toHaveLength(imported.length+1);
  const hot=read.mock.calls.length-initial;
  console.log('2 MiB synthetic graph library / 10 warm list calls', {initialReads:initial, repeatedReads:hot, elapsedMs:Math.round(performance.now()-before)});
  expect(hot).toBe(0);
  expect(cold.list().slice(1)).toEqual(expect.arrayContaining(imported));
  const file=path.join(root,'comfy-workflows',imported[0].ref.hash+'.json');
  const valid=fs.readFileSync(file,'utf8');
  fs.writeFileSync(file,valid.replace('x','y'));
  expect(cold.list()).not.toContainEqual(imported[0]);
  expect(()=>cold.get(imported[0].ref)).toThrow(/更改/);
  fs.writeFileSync(file,valid);
  expect(cold.list()).toContainEqual(imported[0]);
  const beforeGet=read.mock.calls.length;
  expect(cold.get(imported[0].ref).graph).toEqual(largeGraph);
  expect(read.mock.calls.length).toBeGreaterThan(beforeGet);
  flows.remove(imported[0].ref);
  expect(cold.list()).not.toContainEqual(imported[0]);
});
it('a graph write interrupted mid-file does not poison all retries for that exact version',()=>{
  const flows=new ComfyFlows(directory());
  const write=fs.writeFileSync;
  vi.spyOn(fs,'writeFileSync').mockImplementationOnce((target,_content,options)=>{
    write(target,'{',options);
    throw Object.assign(new Error('simulated disk full'),{code:'ENOSPC'});
  });
  expect(()=>flows.add('重试',largeGraph)).toThrow(/保存失败/);
  const added=flows.add('重试',largeGraph);
  expect(flows.list()).toContainEqual(added);
});
it('keeps the built-in picker available when the catalog directory becomes unreadable',()=>{
  const flows=new ComfyFlows(directory());
  flows.add('示例',largeGraph);
  vi.spyOn(fs,'readdirSync').mockImplementationOnce(()=>{throw Error('disk offline');});
  expect(flows.list().map(f=>f.builtin)).toEqual([true]);
  expect(flows.list()).toHaveLength(2);
});

const healthy=()=>Response.json({system:{comfyui_version:'test'},devices:[]});
const offline=()=>new TypeError('offline',{cause:{code:'ECONNREFUSED'}});
it('closing during a probe aborts it and a late response never starts a job or reopens a canvas',async()=>{
  const {runtime}=service();
  let release!:(response:Response)=>void;
  let probe!:AbortSignal;
  vi.stubGlobal('fetch',vi.fn((_url,{signal})=>{
    probe=signal;
    return new Promise<Response>(resolve=>{release=resolve;});
  }));
  const opening=runtime.connect();
  runtime.dispose();
  release(healthy());
  await expect(opening).rejects.toThrow();
  expect(probe.aborted).toBe(true);
  await expect(runtime.connect()).rejects.toThrow();
  expect(spawn).not.toHaveBeenCalled();
});
it('shares one launch, tolerates a transient warm-up timeout and stops the owned child once',async()=>{
  const {runtime,child}=service();
  const fetch=vi.fn().mockRejectedValueOnce(offline())
    .mockRejectedValueOnce(new DOMException('busy','TimeoutError')).mockImplementation(healthy);
  vi.stubGlobal('fetch',fetch);
  await Promise.all([runtime.connect(),runtime.connect()]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(spawn).toHaveBeenCalledTimes(1);
  const [,args,options]=vi.mocked(spawn).mock.calls[0] as unknown as [string,string[],{env:NodeJS.ProcessEnv}];
  expect(args).toEqual(expect.arrayContaining(['--offline','--disable-all-custom-nodes']));
  expect(options.env).toMatchObject({HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'});
  expect(options.env.HTTP_PROXY).toBeUndefined();
  runtime.dispose();
  runtime.dispose();
  expect(child.kill).toHaveBeenCalledTimes(1);
});
it('a cancelled waiter cannot submit its prompt or break another request sharing startup',async()=>{
  const {runtime,workflow,child}=service();
  let release!:(response:Response)=>void;
  const fetch=vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{release=resolve;}));
  vi.stubGlobal('fetch',fetch);
  const user=new AbortController();
  const cancelled=runtime.execute(workflow,'取消测试',user.signal);
  const other=runtime.connect();
  user.abort();
  await expect(cancelled).rejects.toThrow();
  release(healthy());
  await other;
  runtime.dispose();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
  expect(child.kill).not.toHaveBeenCalled();
});
it('a cancelled last waiter cannot trigger a late background launch',async()=>{
  const {runtime,workflow}=service();
  let reject!:(reason:Error)=>void;
  const fetch=vi.fn().mockImplementationOnce(()=>new Promise((_,r)=>{reject=r;})).mockImplementation(healthy);
  vi.stubGlobal('fetch',fetch);
  const user=new AbortController();
  const job=runtime.execute(workflow,'取消测试',user.signal);
  user.abort();
  reject(offline());
  await expect(job).rejects.toThrow();
  await new Promise(resolve=>setTimeout(resolve,30));
  expect(spawn).not.toHaveBeenCalled();
  await runtime.connect();
});
it('does not launch into an occupied port or terminate the existing server',async()=>{
  const {runtime,child}=service();
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({system:{},devices:[]})));
  await expect(runtime.connect()).rejects.toThrow(/端口/);
  runtime.dispose();
  expect(spawn).not.toHaveBeenCalled();
  expect(child.kill).not.toHaveBeenCalled();
});

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
function images(reply:(file:string)=>Response){
  const requested:string[]=[];
  vi.stubGlobal('fetch',async (url:string)=>{
    const {pathname,searchParams}=new URL(url);
    requested.push(pathname);
    if(pathname==='/system_stats')return healthy();
    if(pathname==='/prompt')return Response.json({prompt_id:'demo'});
    if(pathname==='/history/demo')return Response.json({demo:{outputs:{'2':{
      text:['文字结果'],images:['first.png','missing.png','bad.png','last.png'].map(filename=>({filename,type:'output'}))
    }}}});
    if(pathname==='/view')return reply(searchParams.get('filename')!);
    throw Error('unexpected request');
  });
  return requested;
}
it('keeps text and good PNGs if one download is missing and another returns a wrong format',async()=>{
  const {runtime,workflow}=service();
  const calls=images(file=>file==='missing.png'?new Response('',{status:404}):
    new Response(file==='bad.png'?Buffer.from('bad'):png,{headers:{'content-type':'image/png'}}));
  const result=await runtime.execute(workflow,'测试',new AbortController().signal);
  expect(result.images).toEqual([png,png]);
  expect(result.text).toContain('文字结果');
  expect(result.text).toMatch(/2 张.*(失败|未能|未保存)/);
  expect(calls.filter(c=>c==='/prompt')).toHaveLength(1);
});
it('never retries the generation when every image is unavailable',async()=>{
  const {runtime,workflow}=service();
  const calls=images(()=>new Response('',{status:404}));
  await expect(runtime.execute(workflow,'测试',new AbortController().signal)).rejects.toThrow(/工作流已执行/);
  expect(calls.filter(c=>c==='/prompt')).toHaveLength(1);
});
it('cancel during a partial download does not present the partial result as successful',async()=>{
  const {runtime,workflow}=service();
  const user=new AbortController();
  const calls=images(file=>{
    if(file==='missing.png')user.abort();
    return new Response(png,{headers:{'content-type':'image/png'}});
  });
  await expect(runtime.execute(workflow,'测试',user.signal)).rejects.toThrow();
  expect(calls.filter(c=>c==='/view')).toHaveLength(2);
});

it('limits health check payloads even when a non-ComfyUI listener returns chunked data',async()=>{
  const {runtime}=service();
  const tooLarge=JSON.stringify({system:{comfyui_version:'x'.repeat(5*1024*1024)},devices:[]});
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(tooLarge)));
  await expect(runtime.connect()).rejects.toThrow(/超过|过大/);
  expect(spawn).not.toHaveBeenCalled();
});
it('a startup deadline releases the failed child so a later connection can recover',async()=>{
  const {runtime,child}=service();
  const realTimeout=AbortSignal.timeout;
  vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>ms===140000
    ? AbortSignal.abort(new DOMException('timeout','TimeoutError')) : realTimeout(ms));
  vi.stubGlobal('fetch',vi.fn().mockRejectedValueOnce(offline()).mockImplementation(healthy));
  await expect(runtime.connect()).rejects.toThrow(/超时/);
  expect(child.kill).toHaveBeenCalledTimes(1);
  await runtime.connect();
  expect(spawn).toHaveBeenCalledTimes(1);
  runtime.dispose();
  expect(child.kill).toHaveBeenCalledTimes(1);
});
