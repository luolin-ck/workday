import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fixture} from '../fixtures/chat-service';
import {OPERATIONS} from '../../src/shared/api';
import * as installer from '../../src/main/comfy/install';

const offline=()=>Promise.reject(new TypeError('offline',{cause:{code:'ECONNREFUSED'}}));
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
async function setup(arch='arm64'){
 const f=await fixture();
 vi.stubGlobal('process',Object.create(process,{arch:{value:arch},platform:{value:'darwin'}}));
 vi.spyOn(os,'release').mockReturnValue('23.0.0');
 const open=vi.fn();
 f.service.comfy.canvas={open,importGraph:vi.fn(),exportGraph:vi.fn(),viewport:vi.fn()};
 const request=vi.fn(offline);
 vi.stubGlobal('fetch',request);
 return {...f,open,request};
}

it.each([['arm64','setup'],['x64','external']])('offers the appropriate setup on %s without installing on open',async(arch,expected)=>{
 const {service,open,request}=await setup(arch);
 await expect(service.call('comfy.open',{})).resolves.toBe(expected);
 expect(open).not.toHaveBeenCalled();
 expect(request).toHaveBeenCalledTimes(1);
 await expect(service.comfy.connect()).rejects.toThrow(/画布/);
});

it('keeps setup explicit and refuses paths, URLs and commands from the renderer',async()=>{
 const {service,request}=await setup();
 expect(OPERATIONS).toContain('comfy.install');
 for(const input of [{root:'/tmp/project'},{url:'https://invalid.test'},{command:'python'}])
  await expect(service.call('comfy.install',input)).rejects.toMatchObject({code:'INVALID'});
 expect(request).not.toHaveBeenCalled();
});

it('keeps existing services available on macOS 13 without offering incompatible PyTorch wheels',async()=>{
 const {service}=await setup();
 vi.mocked(os.release).mockReturnValue('22.6.0');
 await expect(service.call('comfy.open',{})).resolves.toBe('external');
 await expect(service.call('comfy.install',{})).rejects.toThrow(/macOS 14/);
});

it('preserves a broken user link and never offers to replace it',async()=>{
 const {service,dir}=await setup();
 const link=path.join(dir,'comfy-runtime');
 await fs.symlink('missing',link);
 await expect(service.call('comfy.open',{})).rejects.toThrow(/链接/);
 await expect(service.call('comfy.install',{})).rejects.toThrow(/链接/);
 expect(await fs.readlink(link)).toBe('missing');
});

it('opens the model-free starter only once after a new install',async()=>{
 const {service}=await setup();
 vi.spyOn(installer,'installComfy').mockResolvedValue(true);
 await service.call('comfy.install',{});
 vi.stubGlobal('fetch',async()=>Response.json({system:{comfyui_version:'1'},devices:[]}));
 await service.call('comfy.open',{});
 await service.call('comfy.open',{});
 const importer=vi.mocked(service.comfy.canvas!.importGraph);
 expect(importer).toHaveBeenCalledTimes(1);
 expect(Object.values(importer.mock.calls[0][0]).map(node=>node.class_type)).toEqual(['EmptyImage','SaveImage']);
});

it('uses an existing service without installation and rejects an occupied port',async()=>{
 const {service,open}=await setup();
 const request=vi.fn().mockResolvedValueOnce(Response.json({system:{comfyui_version:'1'},devices:[]}))
  .mockResolvedValueOnce(Response.json({system:{},devices:[]}));
 vi.stubGlobal('fetch',request);
 await expect(service.call('comfy.install',{})).resolves.toBe(true);
 await expect(service.call('comfy.open',{})).rejects.toThrow(/端口/);
 expect(open).not.toHaveBeenCalled();
 expect(request).toHaveBeenCalledTimes(2);
});

it('shares concurrent installs and removes the incomplete runtime if the source is untrusted',async()=>{
 const {service,dir}=await setup();
 const before=(await fs.readdir(dir)).sort();
 const request=vi.fn(async(url:string)=>{
  if(url.startsWith('http://127.0.0.1:8188/'))return offline();
  return new Response('invalid');
 });
 vi.stubGlobal('fetch',request);
 const attempts=await Promise.allSettled([service.call('comfy.install',{}),service.call('comfy.install',{})]);
 for(const attempt of attempts)expect(attempt).toMatchObject({status:'rejected',reason:{message:expect.stringContaining('校验')}});
 expect(request.mock.calls.filter(([url])=>url.startsWith('https://codeload.github.com/'))).toHaveLength(1);
 expect((await fs.readdir(dir)).sort()).toEqual(before);
});

it('waits for interrupted installation cleanup before quitting',async()=>{
 const {service,dir}=await setup();
 let ready!:()=>void;
 const started=new Promise<void>(resolve=>{ready=resolve;});
 vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
  if(url.startsWith('http://127.0.0.1:8188/'))return offline();
  ready();
  return new Promise((_,reject)=>init.signal!.addEventListener('abort',()=>setTimeout(()=>reject(Error('closed')),20)));
 }));
 const attempt=service.call('comfy.install',{}).catch(()=>{});
 await started;
 await service.comfy.dispose();
 const remaining=(await fs.readdir(dir)).filter(file=>file.startsWith('comfy-local-'));
 await attempt;
 expect(remaining).toEqual([]);
});
