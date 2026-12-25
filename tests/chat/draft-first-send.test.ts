import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
import {emptyContext,type Conversation,type Message} from '../../src/shared/types';
import {done,fixture} from '../fixtures/chat-service';

it('commits the selected project, harness, date and draft attachments with the first accepted turn',async()=>{
 const f=await fixture();
 const project=await f.service.call('projects.save',{name:'Fixture project',description:'',directory:f.dir});
 const definition=await f.service.call('harness.get',{projectId:project.id,id:BUILTIN_HARNESS_IDS.standard});
 const harness={id:definition.id,version:definition.versions[0].version,hash:definition.versions[0].hash};
 const owner={projectId:project.id,conversationId:null,draftKey:randomUUID()};
 const refs=await f.service.pasteAttachments(owner,[{name:'first.txt',bytes:Buffer.from('SYNTHETIC_FIRST_ATTACHMENT')}]);
 const payload={conversationId:null,owner,text:'',model:f.model,harness,context:{...emptyContext(),date:'2026-11-23',attachmentRefs:refs}};
 const count=()=>f.store.list<Conversation>('conversations').length;
 const original=count();
 await expect(f.service.call('chat.send',{...payload,harness:{...harness,version:999}})).rejects.toThrow('Harness');
 await expect(f.service.call('chat.send',{...payload,invokedSkill:{id:randomUUID(),version:1}})).rejects.toThrow('Skill');
 expect(count()).toBe(original);
 expect(f.store.list('requests')).toHaveLength(0);
 expect(await f.service.call('context.attachments.preview',{owner,tokens:[refs[0].token]})).toEqual({});
 f.response(turn=>turn.onDelta(turn.instructions.includes('你是流程规划节点')?'{"steps":["核对文件"]}':'已核对'));
 const sent=await f.service.call('chat.send',payload);
 await done(f,sent);
 expect(count()).toBe(original+1);
 expect(f.store.get<Conversation>('conversations',sent.conversationId)).toMatchObject({projectId:project.id,harness,context:{date:payload.context.date}});
 expect(f.store.get<Message>('messages',sent.userMessageId)).toMatchObject({conversationId:sent.conversationId,snapshot:{projectId:project.id,attachments:[{name:'first.txt'}]}});
 expect((await f.service.call('work.list',{conversationId:sent.conversationId}))[0]).toMatchObject({projectId:project.id,harness:{ref:harness}});
 expect(JSON.stringify(f.bodies)).toContain('SYNTHETIC_FIRST_ATTACHMENT');
 await expect(f.service.call('context.attachments.preview',{owner,tokens:[refs[0].token]})).rejects.toThrow();
});

it('accepts a draft once when two identical first messages arrive concurrently',async()=>{
 const f=await fixture();
 const payload={conversationId:null,owner:{projectId:null,conversationId:null,draftKey:randomUUID()},text:'FIRST',model:f.model,harness:null,context:emptyContext()};
 const attempts=await Promise.allSettled([f.service.call('chat.send',payload),f.service.call('chat.send',payload)]);
 const accepted=attempts.filter(result=>result.status==='fulfilled');
 expect(accepted).toHaveLength(1);
 await done(f,accepted[0].value);
 expect(f.store.list('requests')).toHaveLength(1);
 expect(f.store.list('conversations')).toHaveLength(2);
});
