import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture} from '../fixtures/chat-service';
import {emptyContext,type Task,type TaskDraft,type AppEvent} from '../../src/shared/types';

const planned={title:'核对排期',date:'2099-01-07',notes:'原文',projectId:null,completed:false};
async function setup(){
 const f=await fixture(),task=await f.service.call('tasks.save',planned),messageId=randomUUID();
 const draft:TaskDraft={id:randomUUID(),version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),conversationId:f.chat.id,messageId,projectId:null,taskIds:[task.id],actions:[{type:'reschedule',taskId:task.id,expectedVersion:task.version,date:'2099-01-09'}],status:'pending',appliedTaskIds:[]};
 await f.store.transaction(()=>f.store.put('drafts',draft));return {...f,task,draft};
}
it('emits committed row deltas for add, update, delete and restore',async()=>{
 const {service}=await fixture(),events:AppEvent[]=[];service.subscribe(e=>events.push(e));
 const a=await service.call('tasks.save',planned);
 const b=await service.call('tasks.save',{...planned,id:a.id,expectedVersion:a.version,completed:true});
 const c=await service.call('tasks.delete',{id:b.id,expectedVersion:b.version});
 const d=await service.call('tasks.restore',{id:c.id,expectedVersion:c.version});
 expect(events).toEqual([a,b,c,d].map(t=>({type:'stateChanged',tasks:[t]})));
});
it('validates task form fields, restores all old values on undo and never replays undo',async()=>{
 const {service,draft,task,store}=await setup();
 const next=await service.call('drafts.save',{id:draft.id,expectedVersion:1,actions:[
   {type:'update',taskId:task.id,expectedVersion:1,title:'核对新版',date:'2099-02-01',priority:'P1'},
   {type:'create',title:'新建',date:planned.date,projectId:null,priority:'P0'}
 ]});
 const applied=await service.call('drafts.apply',{id:draft.id,expectedVersion:next.version}) as TaskDraft;
 expect(store.get('tasks',task.id)).toMatchObject({title:'核对新版',date:'2099-02-01',priority:'P1'});
 expect(store.get('tasks',applied.appliedTaskIds[1])).toMatchObject({priority:'P0'});
 expect((await service.call('state.get',{})).drafts[0]).toMatchObject({canUndo:true});
 const request={id:draft.id,expectedVersion:applied.version};
 expect(await service.call('drafts.undo',request)).toMatchObject({status:'undone'});
 expect(store.get('tasks',task.id)).toMatchObject({...planned,priority:'P2',version:3});
 expect(store.get<Task>('tasks',applied.appliedTaskIds[1])?.deletedAt).toBeTruthy();
 await expect(service.call('drafts.undo',request)).rejects.toThrow();
});
it('cannot undo changes after a second edit',async()=>{
 const {service,draft,task,store}=await setup();
 const applied=await service.call('drafts.apply',{id:draft.id,expectedVersion:1});
 await service.call('tasks.save',{...planned,id:task.id,expectedVersion:2,title:'后续修改'});
 await expect(service.call('drafts.undo',{id:draft.id,expectedVersion:applied.version})).rejects.toMatchObject({code:'CONFLICT'});
 expect(store.get('tasks',task.id)).toMatchObject({title:'后续修改'});
});
it('can explicitly enable a schedule and retain the exact next slot after rename',async()=>{
 const {service,model}=await fixture();
 const input={name:'原名',spec:{kind:'daily' as const,time:'12:30',timezone:'Asia/Shanghai'},model,projectId:null,context:emptyContext(),prompt:'清单'};
 const active=await service.call('schedules.save',{...input,enabled:true});
 expect(active.enabled).toBe(true);
 const saved=await service.call('schedules.save',{...input,id:active.id,expectedVersion:active.version,name:'新名称'});
 expect(saved).toMatchObject({enabled:true,status:'active',nextRunAt:active.nextRunAt,nextSlot:active.nextSlot,name:'新名称'});
 const changed=await service.call('schedules.save',{...input,id:saved.id,expectedVersion:saved.version,prompt:'新提示词'});
 expect(changed.enabled).toBe(false);
});
it('ordinary save of a renamed enabled schedule keeps the original execution time',async()=>{
 const {service,model}=await fixture();
 const input={name:'每日清单',spec:{kind:'daily' as const,time:'12:30',timezone:'Asia/Shanghai'},model,projectId:null,context:emptyContext(),prompt:'清单'};
 const paused=await service.call('schedules.save',input);
 const active=await service.call('schedules.toggle',{id:paused.id,expectedVersion:paused.version,enabled:true});
 const saved=await service.call('schedules.save',{...input,id:active.id,expectedVersion:active.version,name:'每日工作清单'});
 expect(saved).toMatchObject({enabled:true,status:'active',nextRunAt:active.nextRunAt});
});
