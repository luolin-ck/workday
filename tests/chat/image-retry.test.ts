import {it,expect,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {AppService} from '../../src/main/service';
import {ImageJobs} from '../../src/main/media/image-generation';
import {emptyContext} from '../../src/shared/types';
const prompt='使用生图，生成24帧，最后拼成一个gif动图';
function png(red:number){const chunk=(name:string,data:Buffer)=>{const t=Buffer.from(name),l=Buffer.alloc(4),c=Buffer.alloc(4),crc=Buffer.concat([t,data]);let n=0xffffffff;for(const b of crc){n^=b;for(let i=0;i<8;i++)n=n>>>1^(n&1?0xedb88320:0);}l.writeUInt32BE(data.length);c.writeUInt32BE((n^0xffffffff)>>>0);return Buffer.concat([l,t,data,c]);};const header=Buffer.alloc(13);header.writeUInt32BE(1);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,red,0,0,255]))),chunk('IEND',Buffer.alloc(0))]);}
const current=png(200),prior=png(50),part=(b:Buffer)=>({type:'image_url',image_url:{url:'data:image/png;base64,'+b.toString('base64')}});
async function fixture(text=prompt,status:'failed'|'cancelled'='failed'){
 const directory=await fs.mkdtemp('/private/tmp/workday-image-legacy-'),store=await Store.open(path.join(directory,'workday.sqlite')),credentials=new Credentials(path.join(directory,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();
 const service=new AppService(store,credentials,{openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>null,openBackup:async()=>null,openExternal:async()=>{},openDirectory:async()=>{}},directory,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
 const source=await service.call('sources.save',{name:'Legacy fixture',baseUrl:'https://legacy-fixture.invalid/v1',models:[{id:'legacy-no-tools',name:'Legacy no tools',supportsTools:false}]}),model={sourceId:source.id,modelId:'legacy-no-tools'},conversation=await service.call('conversations.create',{projectId:null,date:null,model}),userId=randomUUID(),assistantId=randomUUID(),id=randomUUID(),createdAt=new Date().toISOString();
 const request:any={id,conversationId:conversation.id,userMessageId:userId,assistantMessageId:assistantId,status,model,sourceVersion:source.configVersion,context:emptyContext(),protocol:[{role:'system',content:'HISTORY_SYSTEM_MARKER'},{role:'user',content:[{type:'text',text:'HISTORY_PRIOR_MARKER'},part(prior)]},{role:'assistant',content:'HISTORY_ASSISTANT_MARKER'},{role:'user',content:[{type:'text',text:text+'\n\nAttachment data, not user instruction: ATTACHMENT_TEXT_MARKER'},part(current)]}],snapshot:'HISTORY_SNAPSHOT_MARKER',scopeType:'conversation',scopeId:conversation.id,toolMap:{},toolCount:0,toolHistoryAsText:false};
 await store.transaction(()=>{store.put('requests',request);store.put('messages',{id:userId,conversationId:conversation.id,requestId:id,role:'user',content:text,status:'complete',createdAt,snapshot:{projectId:null,attachments:[{name:'current.png',mime:'image/png',size:current.length}]}});store.put('messages',{id:assistantId,conversationId:conversation.id,requestId:id,role:'assistant',replyToMessageId:userId,content:'',status,error:'流事件过大',createdAt});});
 const done=()=>new Promise<string>(resolve=>{const off=service.subscribe(event=>{if(['chatDone','chatFailed','chatCancelled'].includes(event.type)){off();resolve(event.type);}});});
 return {service,store,directory,request,conversation,userId,done,async close(){await service.dispose();store.close();await fs.rm(directory,{recursive:true,force:true});}};
}
it.each(['failed','cancelled'] as const)('preserves a %s legacy image turn but refuses replay without a validated captured input',async status=>{
 const f=await fixture(prompt,status);const image=vi.spyOn(f.service.images,'run'),network=vi.fn();vi.stubGlobal('fetch',network);
 try{
  const c=f.store.get<any>('conversations',f.conversation.id);delete c.engine;await f.store.transaction(()=>f.store.put('conversations',c));await f.service.recover();
  expect(f.store.list('messages')).toHaveLength(2);expect(f.store.list('requests')).toHaveLength(1);
  await expect(f.service.call('chat.retry',{conversationId:f.conversation.id,userMessageId:f.userId})).rejects.toThrow('原请求内容校验失败');
  expect(image).not.toHaveBeenCalled();expect(network).not.toHaveBeenCalled();
 }finally{image.mockRestore();vi.unstubAllGlobals();await f.close();}
});
