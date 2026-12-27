import {it,expect,vi} from 'vitest';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';
import {syntheticSheet} from '../fixtures/image-sheet';
import {randomUUID} from 'node:crypto';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';

it('emits image progress at exact offsets in the persisted transcript and replaces it on completion',async()=>{
 const f=await setup();
 const run=f.service.images.run.bind(f.service.images);
 vi.spyOn(f.service.images,'run').mockImplementation(async(id,signal,progress)=>{
  await progress!('准备图片');
  return run(id,signal,progress);
 });
 const checkpoints:{text?:string;offset?:number;stored:string}[]=[];
 const off=f.service.subscribe(event=>{
  if(event.type!=='chatDelta')return;
  const stored=f.store.list<{role:string;requestId:string;content:string}>('messages')
   .find(m=>m.role==='assistant'&&m.requestId===event.requestId)!.content;
  checkpoints.push({text:event.text,offset:event.textOffset,stored});
 });
 try{
  const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'生成一张图片',model:null,context:emptyContext()});
  await done(f,sent);
  expect(checkpoints).toEqual([
   {text:'准备图片',offset:0,stored:'准备图片'},
   {text:'\n正在生图：image-only',offset:4,stored:'准备图片\n正在生图：image-only'}
  ]);
  expect((await f.service.call('conversations.history',{id:f.chat.id})).at(-1)?.content).toBe('图片已生成。');
 }finally{off();}
});

it('binds the chosen harness and project to an image-only first message without a chat model',async()=>{
 const f=await setup();
 const project=await f.service.call('projects.save',{name:'Image fixture',description:'',directory:f.dir});
 const definition=await f.service.call('harness.get',{projectId:project.id,id:BUILTIN_HARNESS_IDS.standard});
 const harness={id:definition.id,version:definition.versions[0].version,hash:definition.versions[0].hash};
 const owner={projectId:project.id,conversationId:null,draftKey:randomUUID()};
 const sent=await f.service.call('chat.send',{conversationId:null,text:'生成一张图片',owner,model:null,harness,context:emptyContext()});
 await done(f,sent);
 expect(f.store.get('conversations',sent.conversationId)).toMatchObject({projectId:project.id,model:null,harness});
 expect(f.store.get('messages',sent.userMessageId)).toMatchObject({conversationId:sent.conversationId,snapshot:{projectId:project.id}});
 expect(f.host.turns).toHaveLength(0);
 expect(f.network).toHaveBeenCalledTimes(1);
});

it('does not bypass the two-model requirement with an image-only first message',async()=>{
 const f=await setup();
 const definition=await f.service.call('harness.get',{id:BUILTIN_HARNESS_IDS.adversarial});
 const harness={id:definition.id,version:definition.versions[0].version,hash:definition.versions[0].hash};
 const owner={projectId:null,conversationId:null,draftKey:randomUUID()};
 const before=f.store.list('conversations').length;
 await expect(f.service.call('chat.send',{conversationId:null,text:'生成一张图片',owner,model:null,harness,context:emptyContext()}))
  .rejects.toThrow('请先选择两个对话模型');
 expect(f.store.list('conversations')).toHaveLength(before);
 expect(f.network).not.toHaveBeenCalled();
});
async function setup(){const f=await fixture();let s=await f.service.call('sources.save',{name:'Images',baseUrl:'https://images.invalid/v1',models:[{id:'image-only',name:'Images',supportsTools:false,supportsChat:false} as any]});s=await f.service.call('sources.imageModels' as any,{id:s.id,expectedVersion:s.version,imageModelIds:['image-only']} as any) as any;await f.service.call('settings.imageGeneration' as any,{primary:{sourceId:s.id,modelId:'image-only'},fallback:null} as any);const network=vi.fn(async()=>Response.json({data:[{b64_json:syntheticSheet().toString('base64')}]}));vi.stubGlobal('fetch',network);return {...f,network,imageSource:s};}
it('generates without a chat model or Codex and preserves the existing conversation model',async()=>{const f=await setup();const c=await f.service.call('conversations.create',{projectId:null,date:null,model:null});const sent=await f.service.call('chat.send',{conversationId:c.id,text:'生成一张图片',model:null as any,context:emptyContext()});await done(f,sent);expect(f.host.turns).toHaveLength(0);expect(f.network).toHaveBeenCalledTimes(1);expect(f.store.get<any>('conversations',c.id).model).toBeNull();const message=(await f.service.call('conversations.history',{id:c.id})).at(-1)!;expect(message.media).toHaveLength(1);const read=await f.service.call('media.read',{messageId:message.id,artifactId:message.media![0].id});expect(read.dataUrl).toContain('data:image/png');await f.service.call('sources.delete',{id:f.imageSource.id,expectedVersion:f.imageSource.version});const retry=await f.service.call('chat.retry',{conversationId:c.id,userMessageId:sent.userMessageId});await done(f,retry);expect(f.network).toHaveBeenCalledTimes(1);});
it('exposes a single image job through an agent tool and preserves the artifact if later text fails',async()=>{const f=await setup();let s=(await f.service.call('state.get',{})).sources.find(s=>s.id===f.model.sourceId)!;await f.service.call('sources.save',{id:s.id,expectedVersion:s.version,name:s.name,baseUrl:s.baseUrl,models:[{...s.models[0],supportsTools:true}]});f.response(async turn=>{expect((turn as any).native.tools.some((t:any)=>t.name==='workday_media_generate')).toBe(true);const first=JSON.parse(await turn.onTool('image-1','workday_media_generate',{prompt:'A synthetic illustration',mode:'single'}));expect(first.media).toHaveLength(1);const second=JSON.parse(await turn.onTool('image-2','workday_media_generate',{prompt:'A synthetic illustration',mode:'single'}));expect(second.jobId).toBe(first.jobId);throw new Error('synthetic later text failure');});const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'用工具制作插画并说明',model:f.model,context:emptyContext()});await done(f,sent,'failed');expect(f.network).toHaveBeenCalledTimes(1);const reply=f.store.get<any>('messages',f.store.get<any>('requests',sent.requestId).assistantMessageId);expect(reply.media).toHaveLength(1);expect(reply.imageJobId).toBeTruthy();expect(f.store.get<any>('requests',sent.requestId).pendingTool).toBeUndefined();await (f.service as any).validateBackup(await f.service.backup());});

it('does not send a second image when the agent asks for different parameters in the same turn',async()=>{const f=await setup();const s=(await f.service.call('state.get',{})).sources.find(s=>s.id===f.model.sourceId)!;await f.service.call('sources.save',{id:s.id,expectedVersion:s.version,name:s.name,baseUrl:s.baseUrl,models:[{...s.models[0],supportsTools:true}]});f.response(async turn=>{await turn.onTool('one','workday_media_generate',{prompt:'first',mode:'single'});await turn.onTool('two','workday_media_generate',{prompt:'different',mode:'single'});});const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'制作插画',model:f.model,context:emptyContext()});await done(f,sent,'failed');expect(f.network).toHaveBeenCalledTimes(1);expect(f.store.get<any>('requests',sent.requestId).pendingTool).toBeUndefined();expect(f.store.get<any>('messages',f.store.get<any>('requests',sent.requestId).assistantMessageId).media).toHaveLength(1);});

it('keeps the image artifact visible when regenerating the agent text without generating another image',async()=>{const f=await setup();const s=(await f.service.call('state.get',{})).sources.find(s=>s.id===f.model.sourceId)!;await f.service.call('sources.save',{id:s.id,expectedVersion:s.version,name:s.name,baseUrl:s.baseUrl,models:[{...s.models[0],supportsTools:true}]});f.response(async turn=>{await turn.onTool('one','workday_media_generate',{prompt:'illustration',mode:'single'});turn.onDelta('Here is the illustration');});const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'制作插画并说明',model:f.model,context:emptyContext()});await done(f,sent);const first=f.store.get<any>('messages',f.store.get<any>('requests',sent.requestId).assistantMessageId);f.response(turn=>{expect(turn.toolsEnabled).toBe(false);turn.onDelta('An improved explanation');});const retried=await f.service.call('chat.retry',{conversationId:f.chat.id,userMessageId:sent.userMessageId});await done(f,retried);const reply=f.store.get<any>('messages',f.store.get<any>('requests',retried.requestId).assistantMessageId);expect(reply.media).toEqual(first.media);expect(reply.imageJobId).toBe(first.imageJobId);expect(f.network).toHaveBeenCalledTimes(1);expect(f.host.turns).toHaveLength(2);expect((await f.service.call('conversations.history',{id:f.chat.id})).find(m=>m.id===reply.id)?.snapshot).toMatchObject({mediaTool:true});expect((await f.service.call('media.read',{messageId:reply.id,artifactId:reply.media[0].id})).dataUrl).toContain('data:image/png');});

it('settles a cancelled image tool as unknown without leaving a running pending tool',async()=>{const f=await setup();const s=(await f.service.call('state.get',{})).sources.find(s=>s.id===f.model.sourceId)!;await f.service.call('sources.save',{id:s.id,expectedVersion:s.version,name:s.name,baseUrl:s.baseUrl,models:[{...s.models[0],supportsTools:true}]});const network=vi.fn(async(_url:string,init:RequestInit)=>new Promise<Response>((_resolve,reject)=>init.signal!.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true})));vi.stubGlobal('fetch',network);f.response(async turn=>{await turn.onTool('one','workday_media_generate',{prompt:'illustration',mode:'single'});});const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'制作插画',model:f.model,context:emptyContext()});await vi.waitFor(()=>expect(network).toHaveBeenCalledTimes(1),{timeout:10000});await f.service.call('chat.cancel',{requestId:sent.requestId});await done(f,sent,'cancelled');const request=f.store.get<any>('requests',sent.requestId);expect(request.pendingTool).toBeUndefined();expect((await f.service.images.load(request.mediaJobId)).generation).toBe('unknown');expect(f.store.list<any>('messages').filter(m=>m.requestId===sent.requestId&&m.role==='tool').flatMap(m=>m.toolCalls)).toContainEqual(expect.objectContaining({id:'one',name:'workday_media_generate',status:'unknown'}));});

it.each(['primary','fallback'])('stops fallback after %s revocation and blocks deleting an image source while a job is using it',async(target)=>{const f=await setup();let backup=await f.service.call('sources.save',{name:'Backup image',baseUrl:'https://backup.invalid/v1',models:[{id:'backup',name:'Backup',supportsTools:false}]});backup=await f.service.call('sources.imageModels',{id:backup.id,expectedVersion:backup.version,imageModelIds:['backup']});await f.service.call('settings.imageGeneration',{primary:{sourceId:f.imageSource.id,modelId:'image-only'},fallback:{sourceId:backup.id,modelId:'backup'}});const network=vi.fn(async()=>{await expect(f.service.call('sources.delete',{id:backup.id,expectedVersion:backup.version})).rejects.toThrow('正在生成');const revoked=target==='primary'?f.imageSource:backup;await f.service.call('sources.toggle',{id:revoked.id,expectedVersion:revoked.version,enabled:false});return Response.json({error:{code:'server_error'}},{status:500});});vi.stubGlobal('fetch',network);const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'生成图片',model:null,context:emptyContext()});await done(f,sent,'failed');expect(network).toHaveBeenCalledTimes(1);const r=f.store.get<any>('requests',sent.requestId);expect((await f.service.images.load(r.imageJobId)).attempts).toHaveLength(1);});

it('uses the saved route even when global defaults change during primary execution',async()=>{const f=await setup();let backup=await f.service.call('sources.save',{name:'Backup image',baseUrl:'https://backup.invalid/v1',models:[{id:'backup',name:'Backup',supportsTools:false}]});backup=await f.service.call('sources.imageModels',{id:backup.id,expectedVersion:backup.version,imageModelIds:['backup']});const primary={sourceId:f.imageSource.id,modelId:'image-only'},fallback={sourceId:backup.id,modelId:'backup'};await f.service.call('settings.imageGeneration',{primary,fallback});const models:string[]=[];vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{models.push(JSON.parse(init.body as string).model);if(models.length===1){await f.service.call('settings.imageGeneration',{primary:fallback,fallback:null});return Response.json({error:{code:'server_error'}},{status:500});}return Response.json({data:[{b64_json:syntheticSheet().toString('base64')}]});}));const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'生成图片',model:null,context:emptyContext()});await done(f,sent);expect(models).toEqual(['image-only','backup']);const request=f.store.get<any>('requests',sent.requestId),job=await f.service.images.load(request.imageJobId);expect(job.routing?.primary.modelId).toBe('image-only');expect(job.attempts?.[1].status).toBe('succeeded');});
