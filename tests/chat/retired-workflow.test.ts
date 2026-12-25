import fs from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {OPERATIONS} from '../../src/shared/api';
import {schemas} from '../../src/main/schemas';
import {emptyContext,type Conversation,type Schedule,type ScheduleRun} from '../../src/shared/types';
import {fixture,done} from '../fixtures/chat-service';

const harness={id:'9f769e41-48db-490f-bfc7-1bb01d914465',version:1,hash:'b'.repeat(64)};
const model={sourceId:'4ed0af0f-7c20-4536-af5c-261cb82b7e01',modelId:'ComfyUI'};
const spec={kind:'daily' as const,time:'09:00',timezone:'Asia/Shanghai'};
it('has no editor, network, installation or graph execution API or catalog',async()=>{
 const f=await fixture();
 const state=await f.service.call('state.get',{});
 expect([...OPERATIONS,...Object.keys(schemas),...Object.keys(state),...Object.keys(f.service)].filter(k=>/^comfy/i.test(k))).toEqual([]);
 expect(state.harnesses?.length).toBeGreaterThan(0);
});
it('keeps an old conversation readable but never silently sends to a chat model',async()=>{
 const f=await fixture();
 await f.store.transaction(()=>f.store.put('conversations',{...f.chat,harness}));
 const input={conversationId:f.chat.id,text:'合成测试',context:emptyContext(),model:f.model};
 await expect(f.service.call('chat.send',input)).rejects.toThrow('已停用');
 await expect(f.service.call('chat.send',{...input,model,harness:null})).rejects.toThrow('已停用');
 expect(f.store.get('conversations',f.chat.id)).toMatchObject({harness});
 expect(f.host.turns).toHaveLength(0);
 await done(f,await f.service.call('chat.send',{...input,harness:null}));
 expect(f.host.turns).toHaveLength(1);
});
it.each(['both','model','harness'])('blocks retired %s bindings without rewriting the task or its history',async kind=>{
 const f=await fixture();
 const state=await f.service.call('state.get',{});
 const input={name:'历史定时任务',projectId:null,model:f.model,context:emptyContext(),spec,harness:state.defaultHarness!,prompt:'仅用于测试',enabled:true};
 const base=await f.service.call('schedules.save',input);
 const old:Schedule={...base,model:kind==='harness'?f.model:model,harness:kind==='model'?undefined:harness};
 const history:ScheduleRun={id:randomUUID(),triggerId:randomUUID(),triggerType:'manual',scheduleId:old.id,scheduledFor:null,startedAt:old.createdAt,endedAt:old.updatedAt,status:'success',model,conversationId:f.chat.id,error:null};
 await f.store.transaction(()=>{f.store.put('schedules',old);f.store.put('runs',history);});
 await f.service.recover();
 const view=(await f.service.call('state.get',{})).schedules.find(s=>s.id===old.id);
 expect(view).toMatchObject({enabled:false,status:'paused',pauseReason:expect.stringContaining('已停用'),nextRunAt:null});
 await f.service.tick(true,old.nextRunAt!);
 await f.service.tick(false,old.nextRunAt!);
 const edit={id:old.id,expectedVersion:old.version};
 await expect(f.service.call('schedules.toggle',{...edit,enabled:true})).rejects.toThrow('已停用');
 await expect(f.service.call('schedules.run',{id:old.id,triggerId:randomUUID()})).rejects.toThrow('已停用');
 await expect(f.service.call('schedules.save',{...input,...edit,harness,model})).rejects.toThrow('已停用');
 expect(f.host.turns).toHaveLength(0);
 expect(f.store.get('schedules',old.id)).toEqual(old);
 expect(await f.service.call('schedules.runs',{id:old.id})).toEqual([history]);
 const saved=await f.service.call('schedules.save',{...input,...edit});
 expect(saved).toMatchObject({id:old.id,enabled:true,harness:input.harness,model:f.model});
 expect(f.store.get('runs',history.id)).toEqual(history);
});

it('keeps six historical PNGs readable through backup and restore, without retrying the original graph',async()=>{
 const f=await fixture();
 const requestId=randomUUID(),userMessageId=randomUUID(),assistantMessageId=randomUUID();
 const owner={conversationId:f.chat.id,userMessageId};
 const jobId=await f.service.images.create(owner,'',{mode:'single',frameCount:1});
 const job=await f.service.images.load(jobId);
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const names=['source.png','comfy-2.png','comfy-3.png','comfy-4.png','comfy-5.png','comfy-6.png'] as const;
 for(const name of names){
  const relativePath='image-jobs/'+jobId+'/'+name;
  await fs.writeFile(f.dir+'/'+relativePath,png);
  job.media.push({id:randomUUID(),jobId,name,relativePath,mime:'image/png',bytes:png.length,
   width:1,height:1,frameCount:1,sha256:createHash('sha256').update(png).digest('hex')});
 }
 await fs.writeFile(f.dir+'/image-jobs/'+jobId+'/manifest.json',JSON.stringify({...job,stage:'complete',generation:'complete',source:job.media[0]}));
 const snapshot={model,sourceName:'旧版合成流程',sourceVersion:1,projectId:null,context:emptyContext(),comfy:harness};
 const common={conversationId:f.chat.id,requestId,snapshot,createdAt:f.chat.createdAt,status:'complete'};
 await f.store.transaction(()=>{
  f.store.put('conversations',{...f.chat,harness});
  f.store.put('requests',{id:requestId,...owner,assistantMessageId,model,status:'complete'});
  f.store.put('messages',{...common,id:userMessageId,role:'user',content:'历史测试'});
  f.store.put('messages',{...common,id:assistantMessageId,role:'assistant',replyToMessageId:userMessageId,content:'历史结果',imageJobId:jobId,media:job.media});
 });
 await expect(f.service.call('chat.retry',owner)).rejects.toThrow('已停用');
 const messages=await f.service.call('conversations.history',{id:f.chat.id});
 expect(messages.find(m=>m.id===assistantMessageId)?.media).toEqual(job.media);
 f.backup(f.dir+'/output.json');
 await f.service.call('data.backup',{});
 const backup=await f.service.call('data.validate',{});
 const copy=await f.service.call('data.restoreCopy',{token:backup!.token});
 for(const item of job.media){
  const result=await f.service.call('media.read',{messageId:assistantMessageId,artifactId:item.id});
  expect(result.dataUrl).toBe('data:image/png;base64,'+png.toString('base64'));
  expect(await fs.readFile(copy.path+'/'+item.relativePath)).toEqual(png);
 }
 expect(f.host.turns).toHaveLength(0);
});
it('does not flush a previous native queue on recovery or when rebinding an old chat',async()=>{
 const f=await fixture();
 const conversationId=f.chat.id;
 const input={conversationId,text:'先前的普通聊天',model:f.model,context:emptyContext()};
 await done(f,await f.service.call('chat.send',input));
 const [work]=await f.service.call('work.list',{conversationId});
 const queued={id:randomUUID(),workId:work.id,text:'保留的排队内容'};
 const saved=f.store.get<Conversation>('conversations',conversationId)!;
 await f.store.transaction(()=>f.store.put('conversations',{...saved,harness,queuedMessages:[queued]}));
 await f.service.recover();
 const read=()=>f.store.get<Conversation>('conversations',conversationId)?.queuedMessages;
 expect(read()).toEqual([queued]);
 expect(f.host.turns).toHaveLength(1);
 const dispatch=()=>f.service.call('chat.sendQueued',{conversationId,inputId:queued.id});
 await expect(dispatch()).rejects.toThrow('已停用');
 expect(read()).toEqual([queued]);
 await done(f,await f.service.call('chat.send',{...input,harness:null,text:'重新选择对话流程'}));
 await f.service.recover();
 expect(read()).toMatchObject([{...queued,error:expect.stringContaining('手动')}]);
 expect(f.host.turns).toHaveLength(2);
 await dispatch();
 await vi.waitFor(()=>expect(f.host.turns).toHaveLength(3));
 expect(read()).toEqual([]);
});

it('persists an explicit replacement when the next turn uses the ordinary image provider',async()=>{
 const f=await fixture();
 const source=await f.service.call('sources.save',{name:'合成图像源',baseUrl:'https://image.invalid/v1',models:[{id:'image',name:'图像',supportsTools:false}]});
 await f.service.call('sources.imageModels',{id:source.id,expectedVersion:source.version,imageModelIds:['image']});
 await f.service.call('settings.imageGeneration',{primary:{sourceId:source.id,modelId:'image'},fallback:null});
 const run=vi.spyOn(f.service.images,'run').mockImplementation(async id=>({...await f.service.images.load(id),stage:'complete',generation:'complete',media:[]}));
 await f.store.transaction(()=>f.store.put('conversations',{...f.chat,harness}));
 const input={conversationId:f.chat.id,text:'生成一张图片',model:f.model,context:emptyContext()};
 await expect(f.service.call('chat.send',input)).rejects.toThrow('已停用');
 expect(run).not.toHaveBeenCalled();
 await done(f,await f.service.call('chat.send',{...input,harness:null}));
 expect(run).toHaveBeenCalledOnce();
 expect(f.store.get<Conversation>('conversations',f.chat.id)?.harness).toBeUndefined();
 expect(f.store.get('conversations',f.chat.id)).toMatchObject({model:f.model});
});
