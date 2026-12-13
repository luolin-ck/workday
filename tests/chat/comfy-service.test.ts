import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext,type Message} from '../../src/shared/types';

const localModel={sourceId:'4ed0af0f-7c20-4536-af5c-261cb82b7e01',modelId:'ComfyUI'};
const spec={kind:'daily',time:'09:00',timezone:'Asia/Shanghai'};
async function setup(){
 const f=await fixture();
 const state=await f.service.call('state.get',{});
 const demo=state.comfyWorkflows?.find(flow=>flow.builtin);
 expect(demo,'a built-in workflow without a model').toBeDefined();
 const exec=vi.spyOn(f.service.comfy,'execute').mockResolvedValue({text:'色卡 #001122',images:[]});
 return {...f,demo:demo!,exec};
}
it('sends only current text directly to ComfyUI even with no chat model, preserves the previous model',async()=>{
 const f=await setup();
 const input={conversationId:f.chat.id,harness:f.demo.ref,model:null,text:'生成图片',context:emptyContext()};
 const sent=await f.service.call('chat.send',input);
 await done(f,sent);
 expect(f.exec).toHaveBeenCalledWith(expect.objectContaining({flow:f.demo}),input.text,expect.any(AbortSignal));
 expect(f.host.turns).toHaveLength(0);
 expect(f.store.get('conversations',f.chat.id)).toMatchObject({harness:f.demo.ref,model:f.model,activeRequestId:null});
 expect(f.store.list<Message>('messages').find(m=>m.role==='assistant')).toMatchObject({status:'complete',content:expect.stringContaining('#001122'),snapshot:{model:localModel}});
 await expect(f.service.call('chat.send',{...input,harness:{...f.demo.ref,hash:'a'.repeat(64)}})).rejects.toThrow();
 await expect(f.service.call('chat.send',{...input,context:{...emptyContext(),knowledgeRefs:[{id:randomUUID(),version:1}]}})).rejects.toThrow();
 expect(f.exec).toHaveBeenCalledTimes(1);
});
it('saves and runs a pinned workflow on a schedule without a source, deduplicates manual runs',async()=>{
 const f=await setup();
 const schedule=await f.service.call('schedules.save',{name:'测试',projectId:null,model:localModel,context:emptyContext(),spec,harness:f.demo.ref,prompt:'晨曦',enabled:true});
 expect(schedule.enabled).toBe(true);
 const input={id:schedule.id,triggerId:randomUUID()};
 const run=await f.service.call('schedules.run',input);
 await vi.waitFor(()=>expect(f.store.get('runs',run.id)).toMatchObject({status:'success'}));
 expect((await f.service.call('schedules.run',input)).id).toBe(run.id);
 expect(f.exec).toHaveBeenCalledTimes(1);
 expect(f.host.turns).toHaveLength(0);
});
it('cancels a ComfyUI job and unlocks the conversation',async()=>{
 const f=await setup();
 f.exec.mockImplementationOnce(async(_flow,_prompt,signal)=>new Promise((_,reject)=>{
  signal.throwIfAborted();signal.addEventListener('abort',()=>reject(signal.reason));
 }));
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,harness:f.demo.ref,model:null,text:'蓝',context:emptyContext()});
 await f.service.call('chat.cancel',{requestId:sent.requestId});
 await done(f,sent,'cancelled');
 expect(f.store.get('conversations',f.chat.id)).toMatchObject({activeRequestId:null});
});
it('ticks automatically, retains all images in backups and keeps the workflow itself local',async()=>{
 const f=await setup();
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 f.exec.mockResolvedValueOnce({text:'输出',images:[png,png,png]});
 const flow=await f.service.call('comfy.save',{name:'合成测试',json:JSON.stringify({'1':{class_type:'PrivateFixtureNode',inputs:{text:'{{prompt}}'}}})});
 const s=await f.service.call('schedules.save',{name:'合成测试',projectId:null,model:localModel,context:emptyContext(),spec,harness:flow.ref,prompt:'自动触发',enabled:true});
 await f.service.tick(false,s.nextRunAt!);
 await vi.waitFor(()=>expect(f.store.list('runs')).toMatchObject([{status:'success',triggerType:'auto'}]));
 const assistant=f.store.list<Message>('messages').find(m=>m.role==='assistant')!;
 expect(assistant.media).toHaveLength(3);
 expect(f.exec).toHaveBeenCalledWith(expect.objectContaining({flow}),'自动触发',expect.any(AbortSignal));
 f.backup(f.dir+'/output.json');
 await f.service.call('data.backup',{});
 const fs=await import('node:fs/promises');
 expect(await fs.readFile(f.dir+'/output.json','utf8')).not.toContain('PrivateFixtureNode');
 const backup=await f.service.call('data.validate',{});
 const copy=await f.service.call('data.restoreCopy',{token:backup!.token});
 for(const item of assistant.media!)expect(await fs.readFile(copy.path+'/'+item.relativePath)).toEqual(png);
 expect(f.host.turns).toHaveLength(0);
});
