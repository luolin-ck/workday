import {expect,it,vi} from 'vitest';
import {emptyContext,type Message} from '../../src/shared/types';
import {done,fixture} from '../fixtures/chat-service';

it('keeps a burst of chat deltas live without exporting the database for every chunk',async()=>{
 const f=await fixture(),chunks=Array.from({length:96},(_,index)=>String(index)+' ');
 const expected=chunks.join(''),transactions=vi.spyOn(f.store,'transaction');
 let streamWrites=0,liveText='',backupText='';
 f.response(async turn=>{
  const before=transactions.mock.calls.length,start=performance.now();
  for(const chunk of chunks)await turn.onDelta(chunk);
  streamWrites=transactions.mock.calls.length-before;
  console.info('96 synthetic deltas:',streamWrites,'database writes in',Math.round(performance.now()-start),'ms');
  const history=await f.service.call('conversations.history',{id:f.chat.id});
  liveText=history.find(m=>m.role==='assistant')!.content;
  backupText=(await f.service.backup()).rows.messages.find((m:Message)=>m.role==='assistant').content;
 });
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'stream fixture',model:f.model,context:emptyContext()});
 await done(f,sent);
 expect(liveText).toBe(expected);
 expect(backupText).toBe(expected);
 expect(f.store.list<Message>('messages').find(m=>m.role==='assistant')?.content).toBe(expected);
 expect(streamWrites).toBeLessThan(chunks.length/4);
});
