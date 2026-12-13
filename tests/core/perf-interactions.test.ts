import {it, expect, vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {DateTime} from 'luxon';
import {fixture} from '../fixtures/chat-service';
import {TaskReminders} from '../../src/main/calendar/task-reminders';

it('reads 400 messages once regardless of earlier cancellations, and only offers the latest eligible attempt', async()=>{
 const f=await fixture(),conversationId=f.chat.id;
 await f.store.transaction(()=>{
  for(let i=0;i<200;i++){
   const requestId='req-'+i,userMessageId='u-'+i;
   const common={conversationId,requestId,createdAt:new Date().toISOString()};
   f.store.put('requests',{id:requestId,conversationId,userMessageId,workId:'w-'+i});
   f.store.put('messages',{...common,id:userMessageId,role:'user',status:'complete',content:'问题'.repeat(25)});
   f.store.put('messages',{...common,id:'a-'+i,role:'assistant',replyToMessageId:userMessageId,status:i<20||i===199?'cancelled':'complete',content:'答'.repeat(500)});
  }
  f.store.put('workSessions',{id:'w-199',status:'paused',runtime:{agents:{}}});
 });
 const reads=vi.spyOn(f.store,'conversationMessages');
 const rows=await f.service.call('conversations.history',{id:conversationId});
 expect(rows).toHaveLength(400);
 expect(rows.filter(m=>m.continuable).map(m=>m.id)).toEqual(['a-199']);
 expect(reads).toHaveBeenCalledTimes(1);
 await f.store.transaction(()=>f.store.put('requests',{id:'retry',conversationId,userMessageId:'u-199',workId:'retried'}));
 expect((await f.service.call('conversations.history',{id:conversationId})).some(m=>m.continuable)).toBe(false);
});

it('finds older complete references behind 50 empty matches and checks a chosen ID without scanning the list', async()=>{
 const f=await fixture(),owner={projectId:null,conversationId:null,draftKey:randomUUID()},id=f.chat.id;
 await f.store.transaction(()=>{
  f.store.put('conversations',{...f.chat,title:'周报',updatedAt:'2025-05-01T00:00:00Z'});
  for(let i=0;i<50;i++)f.store.put('conversations',{...f.chat,id:randomUUID(),title:'周报',updatedAt:'2025-11-01T00:00:00Z'});
  for(let i=0;i<11;i++){
   const common={conversationId:id,requestId:'r'+i,status:'complete'};
   f.store.put('messages',{...common,id:'u'+i,role:'user',content:'问'+i});
   f.store.put('messages',{...common,id:'a'+i,role:'assistant',content:'答'+i});
  }
  f.store.put('messages',{id:'a-retry',conversationId:id,requestId:'retry',replyToMessageId:'u10',status:'complete',role:'assistant',content:'改答'});
 });
 const found=await f.service.call('context.conversations',{owner,query:'周报'});
 expect(found.map(r=>r.id)).toEqual([id]);
 expect(found[0].preview).toContain('改答');
 expect(found[0].preview).not.toMatch(/问0|答10/);
 expect(found[0].preview.split('用户: ')).toHaveLength(11);
 const reads=vi.spyOn(f.store,'list');
 expect(await f.service.call('context.conversations',{owner,query:'',id})).toEqual(found);
 expect(reads.mock.calls.some(([t])=>t==='conversations')).toBe(false);
 await f.store.transaction(()=>f.store.put('conversations',{...f.chat,archived:true}));
 expect(await f.service.call('context.conversations',{owner,query:'',id})).toEqual([]);
});

it('projects work and evidence from the same single read of workSessions', async()=>{
 const f=await fixture(),reads=vi.spyOn(f.store,'list');
 await f.service.call('state.get',{});
 expect(reads.mock.calls.filter(([t])=>t==='workSessions')).toHaveLength(1);
});

it('consecutive idle ticks skip table reads, then honor same-day writes, due times and failed reminders',async()=>{
 const f=await fixture(),start=DateTime.fromISO('2027-01-10T10:00:00',{zone:'Asia/Shanghai'}),day=start.toLocal().toISODate()!;
 let clock=start.toLocal();
 const notify=vi.fn(async()=>true).mockResolvedValueOnce(false);
 const options={tasks:()=>f.store.list<import('../../src/shared/types').Task>('tasks'),revision:()=>f.store.revision('tasks'),now:()=>clock,notify};
 const reminders=await TaskReminders.open(f.dir+'/receipts.json',options);
 const tick=async()=>{await f.service.tick(false,clock.toUTC().toISO()!);await reminders.check();};
 const old={id:'pending',title:'old',priority:'P0',version:1,date:'2026-01-01',completed:false,deletedAt:null};
 const due=clock.plus({minutes:2}).toUTC().toISO()!;
 await f.store.transaction(()=>f.store.put('schedules',{id:'scheduled',version:1,spec:{kind:'once',date:'2027-01-10',time:'10:02',timezone:'Asia/Shanghai'},nextRunAt:due,nextSlot:'2027-01-10T10:02[Asia/Shanghai]',enabled:true,status:'active'}));
 await tick();
 const reads=vi.spyOn(f.store,'list');
 for(let n=0;n<60;n++){clock=clock.plus({seconds:1});await tick();}
 const count=(t:string)=>reads.mock.calls.filter(([table])=>table===t).length;
 console.info('60 idle ticks, task and schedule reads',count('tasks'),count('schedules'));
 expect([count('tasks'),count('schedules')]).toEqual([0,0]);
 await f.store.transaction(()=>f.store.put('tasks',old));await tick();
 expect(f.store.get<any>('tasks',old.id).date).toBe(day);
 expect(notify).toHaveBeenCalledTimes(1);
 clock=clock.plus({minutes:3});await tick();
 expect(f.store.list<any>('runs')).toMatchObject([{status:'missed',scheduledFor:due}]);
 expect(notify).toHaveBeenCalledTimes(1);
 clock=clock.plus({minutes:2});await tick();await tick();
 expect(notify).toHaveBeenCalledTimes(2);
 clock=clock.plus({days:1});await tick();
 expect(notify).toHaveBeenCalledTimes(3);
});
