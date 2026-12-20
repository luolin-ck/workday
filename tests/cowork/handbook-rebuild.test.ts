import {expect,it} from 'vitest';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';

it('rebuilds a selected historical chat after a failed extraction and skips a successful repeat',async()=>{
 const f=await fixture();let calls=0;
 f.host.replyToMemory(async t=>{calls++;await t.onDelta('invalid JSON');});
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text:'以后指标下降时先核对分母。',context:emptyContext()});
 await done(f,sent);await Promise.allSettled([...(f.service as any).pending]);
 expect(calls).toBe(1);
 f.host.replyToMemory(async t=>{
  calls++;
  const input=JSON.parse((t.input[0] as {text:string}).text);
  if(input.materials){
   await t.onDelta(JSON.stringify([{keys:['1'],category:'数据分析',topic:'指标核查',title:'指标下降时，分母变了吗？',
    lead:'同一个比率，换一个分母，就会给出另一种答案。',sections:[{heading:'回到口径',body:'解释变化前，先弄清两次计算分别把谁算了进去。'}]}]));
   return;
  }
  await t.onDelta(JSON.stringify([{kind:'workflow',title:'指标核查',steps:[{text:'指标下降先核对分母。',evidence:[{messageId:input.sources[0].messageId,quote:'以后指标下降时先核对分母。'}]}]}]));
 });
 const rebuilt=await f.service.call('knowledge.rebuild',{conversationId:f.chat.id});
 expect(rebuilt).toEqual({processed:1,skipped:0,failed:0,findings:1});
 expect(await f.service.call('knowledge.rebuild',{conversationId:f.chat.id})).toEqual({processed:0,skipped:1,failed:0,findings:0});
 expect(calls).toBe(3);
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 await expect(f.service.call('knowledge.rebuild',{conversationId:f.chat.id})).rejects.toThrow('自动');
});
