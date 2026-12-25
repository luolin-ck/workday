import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createComposerDrafts} from '../../src/renderer/chat/composer-drafts';
import {emptyContext,type Conversation,type ContextSelection} from '../../src/shared/types';
import type {Call} from '../../src/renderer/shared/feedback';

const scope='home:none';
function newChat():Conversation{
 return {id:randomUUID(),projectId:null,version:1,continuity:true,createdAt:'',updatedAt:'',title:'',model:null,
  archived:false,context:emptyContext(),activeRequestId:null};
}
it('keeps explicit choices and removals across a remount, refresh and restart for new conversations only',async()=>{
 const drafts=createComposerDrafts(),chat=newChat(),other=newChat();
 const chosen={...emptyContext(),taskIds:[randomUUID()],knowledgeRefs:[{id:randomUUID(),version:1}],skillRef:{id:randomUUID(),version:2}};
 let current=chat;
 const save=vi.fn(async(op:string,p:{id:string;expectedVersion:number;context:ContextSelection})=>{
  expect(op).toBe('conversations.context');
  expect(p.id).toBe(chat.id);
  expect(p.expectedVersion).toBe(current.version);
  return current={...current,context:p.context,version:current.version+1};
 });
 const call=save as unknown as Call;
 const first=drafts.choose(chat.id,chat,chosen,call);
 expect(drafts.selection(chat,emptyContext())).toEqual(chosen);
 expect(drafts.selection(other,chosen)).toEqual(other.context);
 await first;
 expect(createComposerDrafts().selection(current,emptyContext())).toEqual(chosen);
 const moved={...current,version:current.version+1,context:emptyContext(),projectId:randomUUID()};
 expect(drafts.selection(moved,chosen)).toEqual(moved.context);
 await drafts.choose(chat.id,current,emptyContext(),call);
 expect(createComposerDrafts().selection(current,chosen)).toEqual(emptyContext());
 const legacy={...other,continuity:undefined};
 await drafts.choose(legacy.id,legacy,chosen,call);
 await drafts.choose('new:none',undefined,chosen,call);
 expect(drafts.selection(legacy,chosen)).toEqual(chosen);
 expect(save).toHaveBeenCalledTimes(2);
});
it('serializes overlapping choices without writing attachment tokens or restoring an earlier selection',async()=>{
 const drafts=createComposerDrafts(),chat=newChat();
 let complete!:()=>void;
 const wait=new Promise<void>(resolve=>{complete=resolve;});
 const save=vi.fn(async(_op:string,p:{expectedVersion:number;context:ContextSelection})=>{
  if(p.expectedVersion===1)await wait;
  return {...chat,version:p.expectedVersion+1,context:p.context};
 });
 const call=save as unknown as Call;
 const file={token:randomUUID(),name:'例子',mime:'text/plain' as const,size:2};
 const attached={...emptyContext(),attachmentRefs:[file]};
 await drafts.choose(chat.id,chat,attached,call);
 expect(save).not.toHaveBeenCalled();
 expect(drafts.selection(chat,attached)).toEqual(attached);
 expect(drafts.selection({...chat,projectId:randomUUID()},attached)).toEqual(emptyContext());
 const selecting=drafts.choose(chat.id,chat,{...attached,taskIds:[randomUUID()]},call);
 const clearing=drafts.choose(chat.id,chat,attached,call);
 expect(drafts.selection(chat,attached)).toEqual(attached);
 const saving=drafts.pendingSave(chat);
 expect(saving).toBeDefined();
 expect(drafts.pendingSave(newChat())).toBeUndefined();
 await Promise.resolve();
 expect(save).toHaveBeenCalledTimes(1);
 complete();
 await Promise.all([selecting,clearing]);
 await expect(saving).resolves.toBe(3);
 expect(drafts.pendingSave(chat)).toBeUndefined();
 expect(save.mock.calls.map(([,p])=>p.expectedVersion)).toEqual([1,2]);
 expect(save.mock.calls.at(-1)?.[1].context.taskIds).toEqual([]);
 expect(JSON.stringify(save.mock.calls)).not.toContain(file.token);
});
it('allows removing stale references one by one without silently restoring a removed task',async()=>{
 const drafts=createComposerDrafts(),chat=newChat();
 const selected={...emptyContext(),knowledgeRefs:[{id:randomUUID(),version:1}]};
 chat.context={...selected,taskIds:[randomUUID()]};
 const save=vi.fn(async(_op:string,p:{context:ContextSelection})=>{
  if(p.context.knowledgeRefs.length)throw Error('资料已过期');
  return {...chat,context:p.context,version:chat.version+1};
 });
 const call=save as unknown as Call;
 await expect(drafts.choose(chat.id,chat,selected,call)).rejects.toThrow('资料已过期');
 expect(drafts.selection(chat,chat.context)).toEqual(selected);
 await drafts.choose(chat.id,chat,emptyContext(),call);
 expect(save.mock.calls.at(-1)?.[1].context).toEqual(emptyContext());
 expect(drafts.selection(chat,chat.context)).toEqual(emptyContext());
});
it('keeps an unsent attachment with its own draft and project when switching text',async()=>{
 const chat=newChat(),id=chat.id,owner=randomUUID();
 const drafts=createComposerDrafts(async()=>({ok:true,entries:[{scope:id,owner,text:'恢复文字'}]}));
 await drafts.recover();
 const attached={...emptyContext(),attachmentRefs:[{token:randomUUID(),name:'附件',mime:'text/plain' as const,size:7}]};
 const call=vi.fn() as unknown as Call;
 await drafts.choose(id,chat,attached,call);
 drafts.edit(id,'待发送附件');
 const withFile=drafts.draftKey(id);
 drafts.restore(id,owner,chat);
 expect(drafts.pendingContexts.get(id)?.attachmentRefs).toBeUndefined();
 drafts.restore(id,withFile,chat);
 expect(drafts.pendingContexts.get(id)?.attachmentRefs).toEqual(attached.attachmentRefs);
});
it('keeps a new conversation’s live references when restoring draft text without reviving a removed task',async()=>{
 const id=randomUUID(),owner=randomUUID();
 const drafts=createComposerDrafts(async()=>({ok:true,entries:[{scope:id,owner,text:'恢复文字'}]}));
 await drafts.recover();
 const original={...emptyContext(),taskIds:[randomUUID()],knowledgeRefs:[{id:randomUUID(),version:1}]};
 drafts.pendingContexts.set(id,original);
 drafts.edit(id,'保留的草稿');
 const saved=drafts.draftKey(id);
 const chat={...newChat(),id,context:original};
 drafts.restore(id,owner,chat);
 expect(drafts.pendingContexts.get(id)).toEqual(original);
 const cleared={...original,taskIds:[]};
 drafts.restore(id,saved,{...chat,context:cleared});
 expect(drafts.inputDrafts.get(id)).toBe('保留的草稿');
 expect(drafts.pendingContexts.get(id)).toEqual(cleared);
});
it('recovers unsent text without overwriting a new input or carrying context, credentials or an attachment token',async()=>{
 const owner=randomUUID(),draft={scope,owner,text:'旧文字'};
 const bridge=vi.fn(async()=>({ok:true,entries:[draft]}));
 const state=createComposerDrafts(bridge);
 const ready=state.recover();
 const context={...emptyContext(),attachmentRefs:[{token:randomUUID(),name:'测试附件',mime:'text/plain' as const,size:123}]};
 state.pendingContexts.set(scope,context);
 state.edit(scope,'新文字');
 await ready;
 expect(state.inputDrafts.get(scope)).toBe('新文字');
 expect(state.saved(scope)).toMatchObject([{text:'旧文字',owner,recovered:true}]);
 expect(state.saved('new:none')).toHaveLength(0);
 expect(bridge).toHaveBeenCalledWith({kind:'write',scope,owner:state.draftKey(scope),text:'新文字'});
 expect(JSON.stringify(bridge.mock.calls)).not.toContain(context.attachmentRefs[0].token);
 state.restore(scope,owner);
 expect(state.inputDrafts.get(scope)).toBe('旧文字');
 expect(state.pendingContexts.get(scope)?.attachmentRefs).toBeUndefined();
 expect(state.saved(scope)).toMatchObject([{text:'新文字',context}]);
 state.clearAfterSend(scope,owner);
 expect(bridge).toHaveBeenLastCalledWith({kind:'write',scope,owner,text:''});
 expect(state.inputDrafts.get(scope)).toBe('新文字');
});
it('does not promote recovered drafts on sending another input, and never persists a component-authoring prompt',async()=>{
 const owner=randomUUID(),draft={scope,owner,text:'上次会话'};
 const bridge=vi.fn(async()=>({ok:true,entries:[draft]}));
 const state=createComposerDrafts(bridge);
 await state.recover();
 state.edit(randomUUID(),'配置密钥',false);
 expect(bridge).toHaveBeenCalledTimes(1);
 state.edit(scope,'当前输入');
 state.clearAfterSend(scope,state.draftKey(scope));
 expect(state.inputDrafts.get(scope)).toBeUndefined();
 expect(state.saved(scope)).toMatchObject([draft].map(({owner,text})=>({owner,text})));
 state.discardRecovered(scope,owner);
 expect(state.saved(scope)).toHaveLength(0);
 expect(bridge).toHaveBeenLastCalledWith({kind:'write',scope,owner,text:''});
});
it('preserves unsent new edits made after a prior send began, and moves plain-text drafts across projects without restoring a duplicate',async()=>{
 const bridge=vi.fn(async()=>({ok:true,entries:[]}));
 const state=createComposerDrafts(bridge);
 await state.recover();
 state.edit(scope,'已发送');
 const first=state.draftKey(scope);
 state.pendingContexts.set(scope,{...emptyContext(),taskIds:[randomUUID()],attachmentRefs:[{token:randomUUID(),name:'本次附件',mime:'text/plain',size:5}]});
 state.edit(scope,'补充内容');
 state.clearAfterSend(scope,first,'已发送');
 expect(state.inputDrafts.get(scope)).toBe('补充内容');
 expect(state.pendingContexts.has(scope)).toBe(false);
 const other='home:'+randomUUID();
 state.change(scope,other,'补充内容',null,null);
 expect(state.inputDrafts.get(other)).toBe('补充内容');
 expect(bridge).toHaveBeenCalledWith({kind:'write',scope,owner:first,text:''});
 expect(bridge).toHaveBeenLastCalledWith({kind:'write',scope:other,owner:state.draftKey(other),text:'补充内容'});
});
it('reports a denied write locally and exposes only the latest text after a successful clear',async()=>{
 const bridge=vi.fn(async()=>({ok:true,entries:[]}));
 const state=createComposerDrafts(bridge);
 await state.recover();
 bridge.mockRejectedValueOnce(new Error('KEYCHAIN_DENIED'));
 state.edit(scope,'只在内存保留');
 await Promise.resolve();
 expect(state.unavailable(scope)).toBe(true);
 expect(state.unavailable('new:none')).toBe(false);
 expect(state.inputDrafts.get(scope)).toBe('只在内存保留');
 state.edit(scope,'');
 await Promise.resolve();
 expect(state.unavailable(scope)).toBe(false);
});

it('keeps a project summary in the current draft only, alongside persistent manual documents',async()=>{
 const drafts=createComposerDrafts(),chat={...newChat(),projectId:randomUUID()};
 const manual={id:randomUUID(),version:1},summary={id:randomUUID(),version:1};
 const chosen={...emptyContext(),knowledgeRefs:[manual,summary]};
 let saved:ContextSelection|undefined;
 const call=async(_op:string,p:{context:ContextSelection})=>{
  saved=p.context;return {...chat,version:2,context:saved};
 };
 await drafts.choose(chat.id,chat,chosen,call as Call,new Set([summary.id]));
 expect(saved?.knowledgeRefs).toEqual([manual]);
 const latest={...chat,version:2,context:saved!};
 expect(drafts.selection(latest,chosen).knowledgeRefs).toEqual([manual,summary]);
 expect(drafts.selection(latest,emptyContext()).knowledgeRefs).toEqual([manual]);
 expect(drafts.selection({...latest,projectId:randomUUID(),context:emptyContext()},chosen).knowledgeRefs).toEqual([]);
});
