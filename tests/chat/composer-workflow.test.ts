import {MantineProvider} from '@mantine/core';
import {createElement, type KeyboardEvent,type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import {TaskDraftPreview} from '../../src/renderer/chat/TaskDraftPreview';
import {Chat} from '../../src/renderer/chat/chat';
import {WorkControls} from '../../src/renderer/chat/WorkInteraction';
import type {WorkSession} from '../../src/shared/cowork';
import {useComposerSuggestions} from '../../src/renderer/chat/ComposerSuggestions';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import {emptyContext,type AppState,type TaskDraft,type Task} from '../../src/shared/types';

it('detaches only an uninstalled Skill from open and saved drafts without dropping other content',async()=>{
 const {createComposerDrafts}=await import('../../src/renderer/chat/composer-drafts');
 const d=createComposerDrafts(),ref={id:'old',version:1};
 const context={...emptyContext(),skillRef:ref,taskIds:['keep']};
 d.pendingContexts.set('a',context);d.inputDrafts.set('a','saved text');
 d.pendingContexts.set('b',context);d.inputDrafts.set('b','open text');
 d.pendingContexts.set('other',{...context,skillRef:{id:'another',version:1}});
 d.change('b','a','open text',null,null,true);
 d.detachSkill(ref.id);
 expect(d.saved('a')[0]).toMatchObject({text:'saved text',context:{skillRef:null,taskIds:['keep']}});
 expect(d.pendingContexts.get('b')).toMatchObject({skillRef:null,taskIds:['keep']});
 expect(d.inputDrafts.get('b')).toBe('open text');
 expect(d.pendingContexts.get('other')?.skillRef?.id).toBe('another');
});

const task={id:'task',title:'复核活动方案',date:'2026-12-14',projectId:null,notes:'',priority:'P1',version:2,completed:false} as Task;
const state={
  skills:[],plugins:[],knowledge:[],tasks:[task],sources:[],projects:[],grants:[],mcpServers:[],
  conversations:[{id:'chat',projectId:null,title:'讨论',context:{...emptyContext(),taskIds:['task'],calendarTasks:false}}],
  workSessions:[],drafts:[]
} as unknown as AppState;
const draft:TaskDraft={id:'draft',conversationId:'chat',messageId:'msg',status:'pending',actions:[
 {type:'reschedule',taskId:'task',expectedVersion:2,date:'2026-12-17'}
],taskIds:['task'],appliedTaskIds:[],version:1,projectId:null,createdAt:'',updatedAt:''};
function render(children:ReactNode,overrides:Partial<AppState>={}){
 const value={state:{...state,...overrides},call:vi.fn(),report:vi.fn()} as unknown as Runtime;
 return renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value,children})}));
}
it.each([
 ['running',false,'停止'],
 ['running',true,'排队发送'],
 ['paused',false,'继续生成'],
 ['interrupted',false,'继续生成'],
 ['waiting_user',false,'停止'],
 ['waiting_user',true,'排队发送'],
] as const)('shows only one primary action while %s (draft: %s)',(status,hasText,primary)=>{
 const work={status,model:{sourceId:'source',modelId:'chat-model'},
  question:status==='waiting_user'?{id:'q',kind:'question',prompt:'请选择',options:['确认'],allowText:false}:undefined} as WorkSession;
 const html=render(createElement(WorkControls,{work,hasText,busy:false,onQueue:vi.fn(),onControl:vi.fn()}));
 expect(html).not.toContain('更多操作');
 expect(html).toContain('chat-model');
 const buttons=html.match(/<button\b[^>]*>/g);
 expect(buttons).toHaveLength(1);
 expect(buttons![0]).toContain('aria-label="'+primary+'"');
});

function suggestionHandler(input:string){
 const field={value:input,selectionStart:input.length,selectionEnd:input.length} as HTMLTextAreaElement;
 let key!:ReturnType<typeof useComposerSuggestions>['onKeyDown'];
 function Harness(){
   const suggestions=useComposerSuggestions({
    input,onInput:vi.fn(),inputRef:{current:field},anchorRef:{current:null},owner:{projectId:null,conversationId:null,draftKey:'draft'},
    scope:'scope',disabled:false,context:emptyContext(),onContext:vi.fn(),onCommand:vi.fn(),onPlugin:vi.fn()
   });
   if(!suggestions.aria['aria-expanded'])suggestions.detect(field);
   key=suggestions.onKeyDown;
   return null;
 }
 render(createElement(Harness));
 return key;
}

it.each([{}, {metaKey:true}, {ctrlKey:true}, {repeat:true}])('owns Enter in the @ menu even before any suggestions arrive (%o)',modifiers=>{
 const key=suggestionHandler('@不存在的对话'),preventDefault=vi.fn();
 expect(key({key:'Enter',nativeEvent:{},preventDefault,...modifiers} as unknown as KeyboardEvent<HTMLTextAreaElement>)).toBe(true);
 expect(preventDefault).toHaveBeenCalled();
});
it('leaves the candidate confirmation keystroke to the IME',()=>{
 const key=suggestionHandler('@输入法'),preventDefault=vi.fn();
 expect(key({key:'Enter',nativeEvent:{isComposing:true},preventDefault} as unknown as KeyboardEvent<HTMLTextAreaElement>)).toBe(true);
 expect(preventDefault).not.toHaveBeenCalled();
});
it('displays the limited task scope on an ordinary conversation',()=>{
 expect(render(createElement(Chat,{conversationId:"chat",date:null}))).toContain('仅选中 1 项');
});
it('renders new chat references from the current conversation even if a cached draft disagrees',async()=>{
 const {composerDrafts}=await import('../../src/renderer/chat/composer-drafts');
 const chat={...state.conversations[0],id:'continuity',version:2,continuity:true as const};
 const view=(c:typeof state.conversations[number])=>render(createElement(Chat,{conversationId:c.id,date:null}),{conversations:[c]});
 try{
  composerDrafts.pendingContexts.set(chat.id,emptyContext());
  expect(view(chat)).toContain('仅选中 1 项');
  expect(view({...chat,continuity:undefined})).not.toContain('仅选中 1 项');
  composerDrafts.pendingContexts.set(chat.id,chat.context);
  expect(view({...chat,context:emptyContext(),version:3})).not.toContain('仅选中 1 项');
 }finally{composerDrafts.pendingContexts.delete(chat.id);}
});
it('shows the task name and date comparison with a per-row exclusion option before application',()=>{
 const html=render(createElement(TaskDraftPreview,{draft,readOnly:false}));
 for(const phrase of ['复核活动方案','2026-12-14','2026-12-17','纳入草案 复核活动方案','编辑待办','高级'])expect(html).toContain(phrase);
});
it('offers review and undo for an applied task draft with an undo receipt',()=>{
 const html=render(createElement(TaskDraftPreview,{readOnly:false,draft:{...draft,status:'applied',appliedTaskIds:['task'],canUndo:true} as TaskDraft}));
 expect(html).toContain('查看待办 复核活动方案');
 expect(html).toContain('撤销');
});

it('keeps the target when switching from a blank composer and preserves both owners on a conflict',async()=>{
 const {createComposerDrafts}=await import('../../src/renderer/chat/composer-drafts');
 const drafts=createComposerDrafts();
 const file={token:'original',name:'参考.txt',size:8,mime:'text/plain' as const};
 const owner=drafts.draftKey('new:a');
 drafts.inputDrafts.set('new:a','原稿');
 drafts.pendingContexts.set('new:a',{...emptyContext(),attachmentRefs:[file]});
 expect(drafts.change('new:b','new:a','',null,null)).toBe('open');
 expect(drafts.inputDrafts.get('new:a')).toBe('原稿');
 drafts.inputDrafts.set('new:b','乙的文字');
 drafts.pendingContexts.set('new:b',{...emptyContext(),taskIds:['b']});
 expect(drafts.change('new:b','new:a','乙的文字',null,null)).toBe('conflict');
 expect(drafts.inputDrafts.get('new:a')).toBe('原稿');
 expect(drafts.change('new:b','new:a','乙的文字',null,null,true)).toBe('copy');
 expect(drafts.inputDrafts.get('new:a')).toBe('乙的文字');
 expect(drafts.inputDrafts.get('new:b')).toBe('乙的文字');
 expect(drafts.pendingContexts.get('new:b')?.taskIds).toEqual(['b']);
 expect(drafts.pendingContexts.get('new:a')?.taskIds??[]).toEqual([]);
 expect(drafts.draftKey('new:a')).not.toBe(owner);
 drafts.restore('new:a',owner);
 expect(drafts.draftKey('new:a')).toBe(owner);
 expect(drafts.pendingContexts.get('new:a')?.attachmentRefs).toEqual([file]);
 expect(drafts.inputDrafts.get('new:a')).toBe('原稿');
 expect(drafts.saved('new:a')[0].text).toBe('乙的文字');
});
it('retains attachment-only drafts and migrates a plain prompt to an empty project',async()=>{
 const {createComposerDrafts}=await import('../../src/renderer/chat/composer-drafts');
 const d=createComposerDrafts(),model={sourceId:'s',modelId:'m'};
 d.pendingContexts.set('new:a',{...emptyContext(),attachmentRefs:[{token:'a',name:'参考.txt',size:8,mime:'text/plain'}]});
 const original=d.draftKey('new:a');
 expect(d.change('new:a','new:b','',null,null)).toBe('open');
 expect(d.change('new:b','new:a','',null,null)).toBe('open');
 expect(d.draftKey('new:a')).toBe(original);
 expect(d.pendingContexts.get('new:a')?.attachmentRefs).toHaveLength(1);
 expect(d.change('new:b','new:a','待办',model,null)).toBe('conflict');
 d.inputDrafts.set('new:b','待办');
 expect(d.change('new:b','new:c','待办',model,null)).toBe('move');
 expect(d.inputDrafts.get('new:c')).toBe('待办');
 expect(d.pendingModels.get('new:c')).toEqual(model);
 expect(d.inputDrafts.has('new:b')).toBe(false);
});

it('narrows the Home context to selected IDs and never implicitly broadens it on deletion',async()=>{
 const {bindTaskScope,selectTask,outOfScopeTask}=await import('../../src/renderer/chat/context-selection');
 const initial=bindTaskScope(emptyContext(),task.date);
 expect(initial).toMatchObject({date:task.date,calendarTasks:false,taskIds:[]});
 const full=bindTaskScope({...initial,calendarTasks:true},task.date);
 expect(bindTaskScope(full,'2026-12-15')).toMatchObject({date:'2026-12-15',calendarTasks:false});
 expect(bindTaskScope(full,null)).toBe(full);
 expect(full.calendarTasks).toBe(true);
 const explicit=selectTask(full,task.id,true);
 expect(bindTaskScope(explicit,task.date)).toMatchObject({taskIds:[task.id],calendarTasks:false});
 expect(bindTaskScope(selectTask(explicit,task.id,false),task.date)).toMatchObject({taskIds:[],calendarTasks:false});
 expect(outOfScopeTask(explicit,[task],null)).toBe(false);
 expect(outOfScopeTask(explicit,[{...task,deletedAt:task.date}],null)).toBe(true);
 expect(outOfScopeTask(explicit,[task],'some-project')).toBe(true);
 expect(()=>selectTask({...explicit,taskIds:Array.from({length:100},(_,i)=>String(i))},'new',true)).toThrow('100');
});
it('rechecks an individual reference and rejects stale, unrelated and missing results',async()=>{
 const {verifyConversation}=await import('../../src/renderer/chat/context-selection');
 const owner={projectId:null,conversationId:null,draftKey:'a'};
 const ref={id:'r',version:42,digest:'d'};
 const call=vi.fn().mockResolvedValue([ref]);
 await verifyConversation(call,owner,ref);
 expect(call).toHaveBeenCalledWith('context.conversations',{owner,id:ref.id,query:''});
 for(const items of [[{...ref,id:'other'}],[{...ref,version:43}],[{...ref,digest:'stale'}],[]]){
  call.mockResolvedValueOnce(items);
  await expect(verifyConversation(call,owner,ref)).rejects.toThrow('已变化');
 }
});

it('shows the selected date, count and opt-in for Home without attaching all tasks',()=>{
 const markup=render(createElement(Chat,{conversationId:null,date:task.date,newDate:task.date,onProjectChange:vi.fn()}));
 expect(markup).toContain('12/14 · 1 项');
 expect(markup).toContain('总结全天');
 expect(markup).toContain('未引用待办');
 expect(markup).not.toContain('自动携带');
});
