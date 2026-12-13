import {expect,it,vi} from 'vitest';
import {fixture} from '../fixtures/chat-service';
import {OPERATIONS} from '../../src/shared/api';
import {allowedCloudRequest,cloudProxy} from '../../src/main/comfy/canvas-policy';

it('starts locally, persists only a machine-specific preference and never connects just by saving',async()=>{
 const {service,store}=await fixture();
 const host={active:false,open:vi.fn(),dispose:vi.fn()};
 service.comfy.cloud=host;
 const connect=vi.spyOn(service.comfy,'connect');
 expect((await service.call('state.get',{})).comfyNetwork).toEqual({mode:'local'});
 expect(OPERATIONS).toContain('comfy.setNetwork');
 expect(OPERATIONS).toContain('comfy.openCloud');
 await expect(service.call('comfy.openCloud',{})).rejects.toThrow(/仅本机/);
 const network={mode:'proxy',port:7890};
 expect(await service.call('comfy.setNetwork',{network})).toEqual(network);
 expect((await service.call('state.get',{})).comfyNetwork).toEqual(network);
 expect(store.get('settings','comfy-network')).toEqual({id:'comfy-network',network});
 expect(JSON.stringify(await service.backup())).not.toContain('comfy-network');
 expect(host.open).not.toHaveBeenCalled();
 await expect(service.call('comfy.openCloud',{url:'https://example.org'})).rejects.toThrow();
 await service.call('comfy.openCloud',{});
 expect(host.open).toHaveBeenCalledExactlyOnceWith(network);
 host.active=true;
 await expect(service.call('comfy.setNetwork',{network:{mode:'local'}})).rejects.toThrow(/关闭/);
 expect((await service.call('state.get',{})).comfyNetwork).toEqual(network);
 host.active=false;
 await service.call('comfy.setNetwork',{network:{mode:'local'}});
 await expect(service.call('comfy.openCloud',{})).rejects.toThrow(/仅本机/);
 expect(connect).not.toHaveBeenCalled();
});
it('rejects arbitrary targets, credentials and invalid ports, and falls back to local for damaged preferences',async()=>{
 const {service,store}=await fixture();
 for(const network of [{mode:'direct'},{mode:'system',port:80},{mode:'proxy',host:'public',port:8080},
  {mode:'proxy',password:'test',port:80},...[0,1.1,8188,65536,'8080'].map(port=>({mode:'proxy',port}))]){
  await expect(service.call('comfy.setNetwork',{network})).rejects.toThrow();
 }
 await store.transaction(()=>store.put('settings',{id:'comfy-network',network:{mode:'proxy',port:8188}}));
 expect((await service.call('state.get',{})).comfyNetwork).toEqual({mode:'local'});
 await expect(service.call('comfy.setNetwork',{network:{mode:'system'}})).resolves.toEqual({mode:'system'});
});
it('limits the separate cloud session to HTTPS/WSS destinations and a loopback HTTP proxy',()=>{
 expect(cloudProxy({mode:'system'})).toEqual({mode:'system'});
 expect(cloudProxy({mode:'proxy',port:7890})).toEqual({mode:'fixed_servers',proxyRules:'http://127.0.0.1:7890'});
 expect(allowedCloudRequest('https://cloud.comfy.org/','mainFrame')).toBe(true);
 for(const url of ['wss://api.comfy.org/ws','https://api.comfy.org/','https://storage.googleapis.com/test','https://cdn.comfy.org/a','https://identitytoolkit.googleapis.com/a','https://challenges.cloudflare.com/','https://a.algolia.net/']){
  expect(allowedCloudRequest(url,'xhr')).toBe(true);
  expect(allowedCloudRequest(url,'mainFrame')).toBe(false);
 }
 for(const url of ['http://cloud.comfy.org/','https://cloud.comfy.org:444','https://a@cloud.comfy.org','https://cloud.comfy.org.example.org/','https://fakealgolia.net/','https://localhost/','http://127.0.0.1:8188/','ws://127.0.0.1:8188/ws','file:///tmp/x','javascript:alert(1)','data:text/html,<h1>x</h1>','blob:http://127.0.0.1:8188/test','bad']){
  expect(allowedCloudRequest(url,'mainFrame')).toBe(false);
  expect(allowedCloudRequest(url,'xhr')).toBe(false);
 }
});
