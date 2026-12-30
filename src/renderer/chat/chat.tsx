import {referenceReply,referenceRequest} from '../../shared/reference-request';
import { FileDraftPreview } from './FileDraftPreview';
import {TaskDraftPreview} from './TaskDraftPreview';
import { ChatTranscript } from './ChatTranscript';
import { ProjectBrowser } from '../projects/ProjectBrowser';
import { ActivityPulse, ReplyFlow, WorkPlan, replyStatus } from './TurnActivity';
import { appendReplyText, markReplyTool, resumeReply, upsertReplyActivity } from '../../shared/chat-stream';
import {toolsAllowed} from '../../shared/model-capability';
import {messageModel as historyModel,previousHistorySource,singleHistoryDestination} from '../../shared/chat-history';
import { contextForComponent, isDebateHarness, type HarnessRef, type WorkArtifact, type WorkSession } from '../../shared/cowork';
import { DebateDialog, type DebatePair } from './DebateDialog';
import {hasRetiredBinding,isRetiredModel,isRetiredWorkflow,RETIRED_WORKFLOW_NOTICE} from '../../shared/retired-workflow';
import {hasPrivateMcpLink,MCP_ADDRESS_NOTICE} from '../../shared/mcp-address';
import {useWorkflowDiscovery} from './WorkflowDiscovery';
import { currentSelection, HarnessPicker } from '../harness/HarnessPicker';
import { groupReplyWork, useCowork } from './cowork';
import { UnboundWorkFiles } from './MessageArtifacts';
import { QueuedMessages, WorkControls, WorkGoal, WorkQuestion } from './WorkInteraction';
import {usesImageShortcut} from './composer-commands';
import {MessageBody,MessageActions,SentAttachments,messageRole} from './ChatMessageContent';
import { createChatDeltaBuffer } from './chat-delta-buffer';
import { acceptRetryAttempt, chatUserResolver, failChatAttempt, inlineToolMessages, mergeChatHistory, mergeToolCalls, visibleChatMessages } from './chat-attempts';
import { ContextPicker,type ContextPickerController } from './ContextPicker';
import { ComposerAttachments,useComposerAttachments } from './ComposerAttachments';
import { useComposerSuggestions } from './ComposerSuggestions';
import {addContextReference,type ComposerCommand} from './composer-commands';
import {composerDrafts,hasReferences} from './composer-drafts';
import {DraftSwitcher} from './DraftSwitcher';
import {bindTaskScope,selectTask,outOfScopeTask} from './context-selection';
import {useComposeIntent} from '../shared/compose-intent';
import './chat-workflow.css';
import type {ContextOwner} from '../../shared/chat-context';
import { taskCalendarDate } from '../../shared/dates';
import { ActionIcon, Button, Textarea, Tooltip, UnstyledButton } from '@mantine/core';
import { useFocusWithin, useMergedRef } from '@mantine/hooks';
import { Icon } from '../shared/icons';
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { emptyContext, type ComponentSession, type ContextSelection, type Draft, type Message, type ModelRef } from '../../shared/types';
import { Empty, Hint, Modal, ModelPicker, ProjectPicker, RuntimeContext, useAction, useApp, type Call } from '../shared/ui';
import {createFeedbackStore} from '../shared/feedback';
import { ComponentDraftPreview } from '../shared/ComponentDraftPreview';
import { ComponentMaterials } from '../shared/ComponentMaterials';
const {inputDrafts,pendingModels,pendingContexts,pendingHarnesses,draftKey}=composerDrafts;
export function prepareChatInput(conversationId: string, text: string) { inputDrafts.set(conversationId, text); }
type ComposerError = { owner: string; key: string; text: string; scope?: string };
type RestoredDraft = { id: string; text: string };
const chatFeedback=createFeedbackStore();

function useHomeComposer(home: boolean) {
  const { ref, focused } = useFocusWithin<HTMLDivElement>();
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    // Portals move focus outside the composer. Observe only its own triggers.
    const sync = () => setOpen(!!node.querySelector('[aria-expanded="true"], [data-context-panel]'));
    const observer = new MutationObserver(sync);
    observer.observe(node, { subtree: true, childList: true, attributeFilter: ['aria-expanded', 'data-context-panel'] });
    sync();
    return () => observer.disconnect();
  }, [home]);
  const merged = useMergedRef(ref, root);
  return { ref: home ? merged : undefined, active: focused || open };
}
function messageModel(snapshot: unknown, sources: {
  id: string;
  name: string;
}[]) {
  if (!snapshot || typeof snapshot !== 'object')
    return '';
  const s = snapshot as {
    model?: ModelRef;
    source?: {
      name?: string;
    };
    sourceName?: string;
  };
  return s.model ? `${s.model.modelId} · ${s.sourceName ?? s.source?.name ?? sources.find(source => source.id === s.model?.sourceId)?.name ?? '模型源已移除'}` : '';
}
const MessageRow=memo(function MessageRow({m,model,showContinue,continueDisabled,showRetry,retryReason,retryMessage,resumeTimeLimit,work,artifacts,archived,waitingApproval,children}:{
  m:Message;model:string;showContinue:boolean;continueDisabled:boolean;showRetry:boolean;retryReason?:string;
  work?:WorkSession;artifacts?:WorkArtifact[];archived?:boolean;waitingApproval?:boolean;children?:ReactNode;
  retryMessage:(message:Message,continuing?:boolean)=>void;
  resumeTimeLimit?:(id:string)=>void;
}) {
  const question = !archived && work?.status === 'waiting_user' ? work.question : undefined;
  const status = question ? undefined : replyStatus(m, work);
  return <article className={`message ${m.role}`} id={`message-${m.id}`} data-message-id={m.id} tabIndex={-1} aria-label={messageRole(m)}>
    <div className="message-group">
    {m.role==='user'&&<SentAttachments message={m}/>}
    {work?.alignment&&<WorkGoal key={'goal:'+work.id+':'+work.alignment.revision} work={work} archived={archived}/>}
    {work?.plan?.length ? <WorkPlan key={work.id} work={work}/> : null}
    {m.role === 'user' ? <MessageBody message={m}/> : m.role === 'tool' && !m.toolCalls?.length
      ? <details className="turn-activity"><summary>工具记录</summary><pre className="activity-detail">{m.content}</pre></details>
      : status?.phase !== 'image' && <ReplyFlow message={m.role === 'tool' ? {...m,content:''} : m} artifacts={artifacts} archived={archived} streaming={status?.phase === 'streaming'}
          running={m.status === 'running' && (!work || work.status === 'running')} waitingApproval={waitingApproval}/>}
    {question&&work&&<WorkQuestion key={question.id} workId={work.id} question={question}/>}
    {status && <div className={`message-status ${status.status}`} data-phase={status.phase} role="status">
      {status.status === 'running' ? <ActivityPulse /> : <Icon name={status.status === 'paused' ? 'pause' : status.status === 'failed' ? 'triangle-alert' : 'info'} size="md"/>}
      <span>{status.label}</span>
      {status.reason && status.reason !== status.label && <p>{status.reason}</p>}
      {showContinue&&<Button size="compact-sm" variant="subtle" type="button" disabled={continueDisabled} onClick={()=>retryMessage(m,true)}>继续生成</Button>}
      {work?.canResumeTimeLimit&&resumeTimeLimit&&!archived&&<Button size="compact-sm" variant="subtle" type="button" disabled={continueDisabled} onClick={()=>resumeTimeLimit(work.id)}>用「{model}」从检查点继续</Button>}
    </div>}
    {children}
    {m.role==='assistant'&&<MessageActions message={m} model={model} artifacts={artifacts} archived={archived} retry={showRetry?{onRetry:()=>retryMessage(m),label:m.status!=='complete'?'重试此轮':m.imageJobId?(m.snapshot as {mediaTool?:boolean})?.mediaTool?'重新生成回复（保留图片）':'重新处理图片（复用已有源图）':'重新生成',disabledReason:retryReason}:undefined}/>}
    </div>
  </article>;
});


function DraftPreview({draft,readOnly,running,componentReady,onSelectTasks}:{onSelectTasks:()=>void;draft:Draft;readOnly:boolean;running:boolean;componentReady:boolean}){return draft.kind==='component'?<ComponentDraftPreview draft={draft} readOnly={readOnly||!componentReady} running={running}/>:draft.kind==='file'?<FileDraftPreview draft={draft} readOnly={readOnly}/>:<TaskDraftPreview draft={draft} readOnly={readOnly} onSelectTasks={onSelectTasks}/>;}
type ChatProps = {
  conversationId: string | null;
  projectVisible?: boolean;
  sourceMessageId?: string;
  onSourceReached?: () => void;
  newProjectId?: string | null;
  date: string | null;
  newDate?: string | null;
  onProjectChange?: (id: string | null) => void;
};
export function Chat(props: ChatProps) {
  const app=useApp();
  const pendingKey=props.conversationId??`${props.onProjectChange?'home':'new'}:${props.newProjectId??'none'}`;
  const scope=props.conversationId?'conversation:'+props.conversationId:'draft:'+draftKey(pendingKey);
  const report=useMemo(()=>chatFeedback.reporter(scope),[scope]);
  const call=useMemo<Call>(()=>(operation,input)=>app.call(operation,input,report),[app.call,report]);
  const [,refreshDraft]=useState(0);
  const [hasMessages, setHasMessages] = useState(false);
  const chat=<ChatContent key={scope} onRestore={()=>refreshDraft(n=>n+1)} {...props} feedbackScope={scope} onHasMessages={setHasMessages}/>;
  const conversation=app.state.conversations.find(item=>item.id===props.conversationId);
  const projectId=conversation?conversation.projectId:props.newProjectId??null;
  const owner={projectId,conversationId:props.conversationId,draftKey:draftKey(pendingKey)};
  return <RuntimeContext.Provider value={{...app,call,report,chatScope:scope}}>
    {!props.onProjectChange && typeof window!=='undefined' && window.workday?.browser
      ? <ProjectBrowser scope={owner} title={conversation?.title||'新聊天'} hasMessages={hasMessages} visible={!!props.projectVisible}>{chat}</ProjectBrowser>
      : chat}
  </RuntimeContext.Provider>;
}
function ChatContent({ onRestore, conversationId, sourceMessageId, onSourceReached, newProjectId = null, date, newDate, onProjectChange, feedbackScope, onHasMessages }: ChatProps & {
  onRestore:()=>void; feedbackScope:string;
  onHasMessages:(present:boolean)=>void;
}) {
  const feedback=useSyncExternalStore(chatFeedback.subscribe,()=>chatFeedback.get(feedbackScope),()=>chatFeedback.get(feedbackScope));
  const { state, call, report, go, openChat, browseProject } = useApp();
  const conversation = state.conversations.find(c => c.id === conversationId);
  const pendingKey = conversationId ?? `${onProjectChange ? 'home' : 'new'}:${newProjectId ?? 'none'}`;
  const [messages, renderMessages] = useState<Message[]>([]);
  const liveMessages = useRef(messages);
  // IPC can deliver a snapshot and several deltas before React's next paint.
  const setMessages = useCallback((update: Message[] | ((previous: Message[]) => Message[])) => {
    const next = typeof update === 'function' ? update(liveMessages.current) : update;
    liveMessages.current = next;
    renderMessages(next);
  }, []);
  const [historyLoadedId, setHistoryLoadedId] = useState<string | null>(null);
  const {visibleMessages,userForMessage,turns,latestReply} = useMemo(()=>{
    const visibleMessages=inlineToolMessages(visibleChatMessages(messages)),userForMessage=chatUserResolver(messages);
    const turns=messages.filter(m=>m.role==='user'&&m.conversationId===conversationId);
    const latestReply=new Map<string,Message>();
    for(const message of visibleMessages){
      if(message.role!=='assistant')continue;
      const user=userForMessage(message);
      if(user)latestReply.set(user.id,message);
    }
    return {visibleMessages,userForMessage,turns,latestReply};
  },[messages,conversationId]);
  const latestUser=turns.at(-1);
  const latestAttempt=latestUser&&latestReply.get(latestUser.id);
  const latestTurn=useRef({latestUser,latestAttempt});
  latestTurn.current={latestUser,latestAttempt};
  const home = !conversationId && !!onProjectChange;
  const [input, setInput] = useState(() => home ? inputDrafts.get(pendingKey) ?? '' : '');
  const chatModel=isRetiredModel(conversation?.model)?null:conversation?.model??state.defaultModel;
  const [model, setModel] = useState<ModelRef | null>(pendingModels.has(pendingKey) ? pendingModels.get(pendingKey)! : chatModel);
  const [chosenHarness, setHarness] = useState<HarnessRef | null>(pendingHarnesses.has(pendingKey) ? pendingHarnesses.get(pendingKey)! : conversation?.harness ?? null);
  const harness = useMemo(() => currentSelection(state.harnesses, chosenHarness, conversation?.harness), [state.harnesses, chosenHarness, conversation?.harness]);
  const [componentSession,setComponentSession]=useState<ComponentSession|null>(null);
  const managerSelected=!!conversation?.componentMode;
  const managerChat=managerSelected||!!componentSession;
  const { works, activeWork } = useCowork(conversationId, !managerChat);
  const retired=!managerChat&&!activeWork&&isRetiredWorkflow(harness);
  const selectedHarness=harness??state.defaultHarness;
  const debate=!managerChat&&!activeWork&&isDebateHarness(selectedHarness);
  const [debateTarget,setDebateTarget]=useState<{draft?:RestoredDraft}|null>(null);
  const [shareChoice,setShareChoice]=useState<string|null>(null);
  const [contextValue, setContext] = useState<ContextSelection>(() => pendingContexts.get(pendingKey) ?? conversation?.context ?? { ...emptyContext(), date });
  const homeDate = home ? date : null;
  const composer = useHomeComposer(home);
  const calendarContext = bindTaskScope(composerDrafts.selection(conversation,contextValue),homeDate);
  const context = managerSelected ? contextForComponent(calendarContext) : calendarContext;
  const owner:ContextOwner={projectId:conversation?conversation.projectId:newProjectId,conversationId,draftKey:draftKey(pendingKey)};
  const [uploading,setUploading]=useState(false);
  const uploadLock=useRef(false);const uploadBusy=useCallback((value:boolean)=>{uploadLock.current=value;setUploading(value);},[]);
  const {busy:materialBusy,run:runMaterial}=useAction();
  const [componentSessionLoaded,setComponentSessionLoaded]=useState(false);
  const [modelOpenRequest,setModelOpenRequest]=useState(0);
  const inputRef=useRef<HTMLTextAreaElement>(null),composerRef=useRef<HTMLDivElement>(null);
  const contextPickerRef=useRef<ContextPickerController>(null);
  const commandScope=JSON.stringify([owner,date,newDate]);
  const commandRuntime=useRef({scope:commandScope,alive:true,revision:0});
  if(commandRuntime.current.scope!==commandScope){commandRuntime.current.scope=commandScope;commandRuntime.current.revision++;}
  useEffect(()=>{commandRuntime.current.alive=true;return()=>{commandRuntime.current.alive=false;};},[]);
  function changeInput(text:string){if(hasPrivateMcpLink(text)){report(MCP_ADDRESS_NOTICE);return}setInput(text);composerDrafts.edit(pendingKey,text,!managerChat&&(!conversationId||!!conversation));}
  const [localRequest, setLocalRequest] = useState<string | null>(null);
  const { busy, run } = useAction();
  const [requestError, setRequestError] = useState<ComposerError | null>(null);
  const [dismissedErrors, setDismissedErrors] = useState<Set<string>>(() => new Set());
  const requestGeneration = useRef(0);
  const requestEvent = useRef<{ scope: string; requestId: string | null; status: 'pending' | 'running' | 'terminal' }>({ scope: commandScope, requestId: null, status: 'running' });
  if (requestEvent.current.scope !== commandScope) requestEvent.current = { scope: commandScope, requestId: null, status: 'running' };
  const activeRequest = useRef(localRequest ?? conversation?.activeRequestId ?? null); activeRequest.current = localRequest ?? conversation?.activeRequestId ?? null;
  const historyRequest = useRef(0);
  useLayoutEffect(() => {
    // Navigation can hide this mounted Chat instead of unmounting it.
    if (inputRef.current?.closest('[hidden]')) requestGeneration.current++;
  });
  const followLatest = useRef(true);
  const currentId = useRef(conversationId);
  const revision = useRef(0);
  const contextOwner = useRef({ id: conversationId, projectId: conversation?.projectId });
  currentId.current = conversationId;
  const sessionCall=useRef(call);sessionCall.current=call;
  const sessionRevision=useRef(0);
  const refreshComponentSession=useCallback(async()=>{
    const id=currentId.current;
    if(!id)return;
    const sequence=++sessionRevision.current;
    try {
      const result=await sessionCall.current('components.session',{conversationId:id});
      if(currentId.current===id&&sessionRevision.current===sequence){setComponentSession(result);setComponentSessionLoaded(true);}
    } catch(error) {
      if(currentId.current===id&&sessionRevision.current===sequence)throw error;
      report(error instanceof Error?error.message:String(error));
    }
  },[]);
  const invokedSkill=useRef<{id:string;version:number}|null>(null);
  useEffect(()=>{invokedSkill.current=null;},[pendingKey,conversation?.projectId,newProjectId]);
  const invokeSkill=(ref:{id:string;version:number})=>{invokedSkill.current=ref;};
  const summaryIds=new Set(state.knowledge.filter(doc=>doc.projectSummary).map(doc=>doc.id));
  function chooseContext(next: ContextSelection) {
    if(conversation?.componentMode&&(next.skillRef||next.mcpRefs.length||next.pluginRefs?.length)){report('管理对话不能混合普通组件，请新建普通聊天。');return;}
    if(invokedSkill.current&&next.skillRef?.id!==invokedSkill.current.id)invokedSkill.current=null;
    const selected = bindTaskScope(next,homeDate);
    void composerDrafts.choose(pendingKey,conversation,selected,call,summaryIds).catch(error=>report('未能保存对话引用，请核对选择。'+error.message));
    setContext(selected);
  }
  useEffect(()=>{
    sessionRevision.current++;
    setComponentSession(null);setComponentSessionLoaded(false);
  },[conversationId]);
  useEffect(()=>{
    if(!conversationId)return;
    void refreshComponentSession().catch(error=>{if(currentId.current===conversationId){setComponentSessionLoaded(true);report(error.message);}});
  },[conversationId,conversation?.version,conversation?.activeRequestId,refreshComponentSession]);
  const catchup = useRef({running:false, dirty:false});
  async function catchUpHistory(id: string) {
    const sync = catchup.current;
    sync.dirty = true;
    if (sync.running) return;
    sync.running = true;
    try {
      while (sync.dirty && currentId.current === id && commandRuntime.current.alive) {
        sync.dirty = false;
        await history(id);
      }
    } catch (error) { report(error instanceof Error ? error.message : String(error)); }
    finally { sync.running = false; }
  }
  const deltas=useMemo(()=>createChatDeltaBuffer((requestId,text,offset)=>{
    if(!conversationId)return;
    const reply=liveMessages.current.find(m=>m.requestId===requestId&&m.role==='assistant');
    if(reply && reply.status!=='running')return;
    const length=reply?.content.length??0;
    if(offset!==undefined){
      if(offset>length){void catchUpHistory(conversationId);return;}
      text=text.slice(length-offset);
      if(!text)return;
    }
    setMessages(previous => {
      const index = previous.findIndex(m => m.requestId === requestId && m.role === 'assistant' && m.status === 'running');
      if (index >= 0)
        return previous.map((m, i) => i === index ? appendReplyText(m,text) : m);
      return [...previous, { id: `stream-${requestId}`, conversationId, requestId, role: 'assistant', content: text, status: 'running', createdAt: new Date().toISOString() }];
    });
  }),[conversationId]);
  async function history(id: string) {
    const sequence = revision.current;
    const scopeRevision = commandRuntime.current.revision, ticket = ++historyRequest.current;
    const current = () => commandRuntime.current.alive && currentId.current === id && commandRuntime.current.revision === scopeRevision && historyRequest.current === ticket;
    let result: Message[];
    try { result = await call('conversations.history', { id }); }
    catch (error) { if (current()) throw error; report(error instanceof Error?error.message:String(error)); return; }
    if (!current()) return;
    deltas.flush();
    setMessages(current => {
      if (sequence === revision.current)
        return result;
      return mergeChatHistory(result, current);
    });
    setHistoryLoadedId(id);
  }
  useEffect(() => {
    revision.current++;
    followLatest.current = true;
    setMessages([]);
    setHistoryLoadedId(null);
    setInput(inputDrafts.get(pendingKey) ?? '');
    setLocalRequest(conversation?.activeRequestId ?? null);
    setHarness(pendingHarnesses.has(pendingKey) ? pendingHarnesses.get(pendingKey)! : conversation?.harness ?? null);
    setModel(pendingModels.has(pendingKey) ? pendingModels.get(pendingKey)! : chatModel);
    setContext(pendingContexts.get(pendingKey) ?? conversation?.context ?? { ...emptyContext(), date:newDate ?? date });
    if (conversationId)
      void history(conversationId).catch(e => report(e.message));
  }, [conversationId]);
  useEffect(() => {
    if (conversationId || newDate === undefined) return;
    setInput(inputDrafts.get(pendingKey) ?? '');
    setModel(pendingModels.has(pendingKey) ? pendingModels.get(pendingKey)! : state.defaultModel);
    setHarness(pendingHarnesses.get(pendingKey) ?? null);
    chooseContext(pendingContexts.get(pendingKey) ?? {...emptyContext(),date:newDate});
  }, [pendingKey,newDate]);
  useEffect(() => {
    if (conversation && contextOwner.current.id === conversationId && contextOwner.current.projectId !== conversation.projectId &&
        (!conversation.continuity || contextOwner.current.projectId !== undefined)) {
      const previous=pendingContexts.get(conversation.id);if(previous?.attachmentRefs?.length)void call('context.attachments.remove',{owner:{projectId:contextOwner.current.projectId??null,conversationId:conversation.id,draftKey:draftKey(conversation.id)},tokens:previous.attachmentRefs.map(a=>a.token)}).catch(e=>report(e.message));
      pendingContexts.delete(conversation.id);
      setContext(conversation.context);
    }
    contextOwner.current = { id: conversationId, projectId: conversation?.projectId };
  }, [conversation?.projectId, conversationId]);
  useEffect(() => {
    if (localRequest && messages.some(message => message.requestId === localRequest && message.role === 'assistant' && message.status !== 'running') && !conversation?.activeRequestId)
      setLocalRequest(null);
  }, [messages, conversation?.activeRequestId]);
  useEffect(() => {
    if (!conversationId && !pendingModels.has(pendingKey) && !model && state.defaultModel)
      setModel(state.defaultModel);
  }, [state.defaultModel]);
  useEffect(() => {
    if (!conversationId && model && !state.sources.some(s => s.enabled && s.chatModelIds?.includes(model.modelId) && s.id === model.sourceId)) {
      pendingModels.delete(pendingKey);
      setModel(null);
    }
  }, [state.sources, conversationId, model, pendingKey]);
  useEffect(() => {
    if (!conversationId)
      return;
    const unsubscribe=window.workday.subscribe(event => {
      if (event.type === 'stateChanged' || event.conversationId !== conversationId || currentId.current !== conversationId)
        return;
      if (event.type !== 'chatDelta') deltas.flush();
      if (event.type === 'chatStarted') {
        if (!event.resumed && liveMessages.current.some(m => m.role === 'assistant' && m.requestId === event.requestId && m.status !== 'running')) return;
        requestEvent.current = { scope: commandRuntime.current.scope, requestId: event.requestId, status: 'running' };
        setRequestError(null);
        if (event.resumed) {
          revision.current++;
          setMessages(previous => previous.map(m => m.role === 'assistant' && m.requestId === event.requestId
            ? {...m,...resumeReply(m),status:'running',error:undefined} : m));
        }
        if(event.userMessageId&&event.continuationPrefix!==undefined){revision.current++;setMessages(previous=>acceptRetryAttempt(previous,conversationId,{requestId:event.requestId,userMessageId:event.userMessageId!,continuationPrefix:event.continuationPrefix},new Date().toISOString()));}
        setLocalRequest(event.requestId);
        // A queued turn can start in main without going through this composer's send().
        if(!event.resumed&&event.continuationPrefix===undefined)void catchUpHistory(conversationId);
        return;
      }
      const {latestUser,latestAttempt}=latestTurn.current;
      const expectedRequest = requestEvent.current.requestId ?? activeRequest.current ?? latestAttempt?.requestId ?? latestUser?.requestId;
      if (requestEvent.current.status === 'pending' || expectedRequest && expectedRequest !== event.requestId || requestEvent.current.status === 'terminal' || latestAttempt?.requestId === event.requestId && latestAttempt.status !== 'running' && requestEvent.current.requestId !== event.requestId) return;
      if (!expectedRequest && ['chatDone', 'chatFailed', 'chatCancelled', 'chatWaiting'].includes(event.type)) {
        // Before history loads, an unowned late event cannot identify the latest attempt.
        void history(conversationId).catch(e => report(e.message));
        return;
      }
      if (event.type === 'chatReplan') {
        revision.current++;
        if (catchup.current.running) catchup.current.dirty=true;
        setMessages(previous => previous.map(m => m.role==='assistant' && m.requestId===event.requestId && m.status==='running'
          ? {...m, ...resumeReply(m,event.continuationPrefix)} : m));
        return;
      }
      if (event.type === 'chatDelta') {
        revision.current++;
        deltas.append(event.requestId,event.text??'',event.textOffset);
      }
      if (event.type === 'chatTool' && event.tool || event.type==='chatActivity' && event.activity) {
        const tool = event.type==='chatTool'?event.tool:undefined;
        const activity = event.type==='chatActivity'?event.activity:undefined;
        if(catchup.current.running)catchup.current.dirty=true;
        revision.current++;
        setMessages(previous => {
          const index = previous.findIndex(m => m.requestId === event.requestId && m.role === 'assistant' && m.status === 'running');
          const base:Message=index>=0?previous[index]:{id:`stream-${event.requestId}`,conversationId,requestId:event.requestId,role:'assistant',content:'',status:'running',createdAt:new Date().toISOString()};
          const next=tool?{...markReplyTool(base,tool.id),toolCalls:mergeToolCalls(base.toolCalls,[tool])}:upsertReplyActivity(base,activity!);
          return index>=0?previous.map((m,i)=>i===index?next:m):[...previous,next];
        });
      }
      if (['chatDone', 'chatFailed', 'chatCancelled', 'chatWaiting'].includes(event.type)) {
        requestEvent.current = { scope: commandRuntime.current.scope, requestId: event.requestId, status: 'terminal' };
        setRequestError(null);
        setLocalRequest(current=>current===event.requestId?null:current);
        const pendingHistory = history(conversationId).catch(e => report(e.message));
        revision.current++;
        if (event.type === 'chatFailed') {
          setMessages(previous => failChatAttempt(previous, conversationId, event.requestId, event.message ?? '回复失败，服务未提供错误详情。', new Date().toISOString()));
        }
        void pendingHistory;
      }
    });
    return ()=>{unsubscribe();deltas.discard();};
  }, [conversationId,deltas]);
  const runningRequest = localRequest ?? conversation?.activeRequestId ?? null;
  const running = requestEvent.current.status === 'terminal' && requestEvent.current.requestId === runningRequest ? null : runningRequest;
  useEffect(()=>setDebateTarget(null),[commandScope,debate,selectedHarness?.hash,running]);
  const source = state.sources.find(s => s.id === model?.sourceId);
  const selectedModel = source?.models.find(m => m.id === model?.modelId);
  const validModel = !!source?.enabled && !!selectedModel && selectedModel.supportsChat!==false && (!!conversationId || !!source.chatModelIds?.includes(selectedModel.id));
  // Only the submitted local composer can create personal references. Neither
  // model output, queues, scheduled jobs nor restored drafts enter this path.
  const referenceIntent=useMemo(()=>managerChat||retired||activeWork?null:referenceRequest(input),
    [input,managerChat,retired,activeWork]);
  function chooseHarness(value:HarnessRef|null,protect=true){
    setShareChoice(null);setHarness(value);
    if(protect)pendingHarnesses.set(pendingKey,value);else pendingHarnesses.delete(pendingKey);
  }
  const discovery=useWorkflowDiscovery({
    scope:commandScope,projectId:owner.projectId,conversationId,model:validModel?model:null,input,edit:changeInput,
    enabled:!managerChat&&!retired&&!activeWork&&!running&&!conversation?.archived&&!referenceIntent&&(!conversationId||!!conversation),
    value:harness,protectedChoice:!!harness||pendingHarnesses.has(pendingKey),select:chooseHarness
  });
  const imageRequest=!discovery.intent&&!referenceIntent&&!debate&&!retired&&!managerChat&&usesImageShortcut(input,selectedHarness);
  const imagePrimary=state.imageGeneration?.primary;
  const imageReady=imageRequest&&!!imagePrimary&&state.sources.some(s=>s.id===imagePrimary.sourceId&&s.enabled&&s.imageModelIds?.includes(imagePrimary.modelId));
  const validSendModel=!retired&&(debate||validModel||imageReady);
  const canSubmit=!!discovery.intent||!!referenceIntent||validSendModel;
  const selectedSkill=state.skills.find(s=>s.id===context.skillRef?.id);
  const needsSkillTools=!debate&&!imageRequest&&validModel&&(!!selectedSkill?.installation||managerSelected)&&!toolsAllowed(selectedModel,source.configVersion);
  const needsMcpTools=!debate&&!imageRequest&&(!selectedModel||!toolsAllowed(selectedModel))&&context.mcpRefs.length>0;
  const workRunning=activeWork?.status==='running';
  const asked=activeWork?.status==='waiting_user'&&activeWork.question;
  const canShareHistory=!debate&&!retired&&!activeWork&&!running&&!imageRequest&&!managerChat;
  const destination=state.sources.find(s=>s.id===model?.sourceId);
  const previousSource=useMemo(()=>canShareHistory&&destination?previousHistorySource(messages,conversationId,{sourceId:destination.id,sourceVersion:destination.configVersion}):undefined,[canShareHistory,messages,conversationId,destination?.id,destination?.configVersion]);
  const previousSourceId=previousSource?.sourceId;
  const graph=state.harnesses?.find(h=>h.id===selectedHarness?.id)?.versions.find(v=>v.hash===selectedHarness?.hash)?.graph;
  const shareKey=previousSource&&destination&&singleHistoryDestination(graph,destination.id)?JSON.stringify([conversationId,previousSource,destination.id,destination.configVersion]):null;
  const previousName=state.sources.find(s=>s.id===previousSourceId)?.name??(visibleMessages.find(m=>previousSourceId&&historyModel(m)?.sourceId===previousSourceId&&m.role==='assistant')?.snapshot as {sourceName?:string}|undefined)?.sourceName??'此前模型源';
  const destinationName=destination?.name;
  const componentReady=!!componentSession?.active&&componentSession.conversationId===conversationId&&managerSelected&&!context.skillRef&&!context.mcpRefs.length&&!context.pluginRefs?.length;
  const componentActions=componentReady&&conversationId?{
    choose:()=>void runMaterial(async()=>{
      if(await call('components.chooseMaterial',{conversationId}))await refreshComponentSession();
    }),
    remove:(token:string)=>void runMaterial(async()=>{
      await call('components.removeMaterial',{conversationId,token});
      await refreshComponentSession();
    }),
    end:()=>void runMaterial(async()=>{
      await call('components.end',{conversationId});
      await refreshComponentSession();
    })
  }:undefined;
  useEffect(()=>{
    if(!managerSelected||!conversationId)return;
    const seed=inputDrafts.get(conversationId);
    if(!seed)return;
    const frame=requestAnimationFrame(()=>{
      const field=inputRef.current;
      if(field?.value===seed){
        field.focus({preventScroll:true});
        field.setSelectionRange(seed.length,seed.length);
      }
    });
    return ()=>cancelAnimationFrame(frame);
  },[conversationId,managerSelected]);
  const projectId = conversation ? conversation.projectId : newProjectId;
  const drafts = state.drafts.filter(d => d.conversationId === conversationId);
  const calendarTaskCount=useMemo(()=>(homeDate||context.calendarTasks)?
    state.tasks.filter(task=>!task.deletedAt&&taskCalendarDate(task)===context.date).length:0,
    [homeDate,context.calendarTasks,context.date,state.tasks]);
  const missingTask=outOfScopeTask(context,state.tasks,projectId);
  const calendarHint=`${context.date} · 当天全部 ${calendarTaskCount} 项待办`;
  const scopeLabel=context.taskIds.length?'仅选中 '+context.taskIds.length+' 项':
    context.date?.slice(5).replace('-','/')+' · '+calendarTaskCount+' 项';
  const scopeHint=context.taskIds.length?'只引用选中的 '+context.taskIds.length+' 项待办，点击修改。':
    calendarHint+(context.calendarTasks?'，已引用全天待办和备注，含其他项目和已完成事项。':'。未引用待办。总结全天会附带所有项目的待办和备注，包括已完成事项。');
  const ownedError = requestError?.owner === pendingKey && requestError.scope === commandScope ? requestError : null;
  const currentError = ownedError;
  const composerError = !running && currentError && !dismissedErrors.has(currentError.key) ? currentError : null;
  function dismissError(error: ComposerError) { setDismissedErrors(previous => new Set(previous).add(error.key)); }
  function runRequest(work: (isCurrent: () => boolean) => Promise<void>) {
    void run(async () => {
      const scopeRevision = commandRuntime.current.revision, generation = ++requestGeneration.current;
      const isCurrent = () => commandRuntime.current.alive && commandRuntime.current.revision === scopeRevision && requestGeneration.current === generation && !!inputRef.current?.isConnected && !inputRef.current.closest('[hidden]');
      if (currentError) dismissError(currentError);
      setRequestError(null);
      requestEvent.current = { scope: commandScope, requestId: null, status: 'pending' };
      try { await work(isCurrent); }
      catch (error) {
        if (isCurrent()) setRequestError({ owner: pendingKey, key: `${pendingKey}:ipc:${generation}`, scope: commandScope, text: error instanceof Error ? error.message : String(error) });
        else report(error instanceof Error ? error.message : String(error));
      } finally {
        if (isCurrent() && requestEvent.current.status === 'pending') requestEvent.current.status = 'running';
      }
    });
  }
  function retryDisabledReason(message:Message){
    if(conversation?.archived)return '聊天已归档，请先恢复';
    if(busy||running||activeWork)return '正在处理请求，请稍后重试';
    if((message.status==='complete'||(message.snapshot as any)?.replacesMessageId)&&userForMessage(message)?.id!==latestUser?.id)return '仅支持重新生成最新一轮';
  }
  function canRetryMessage(message:Message){
    const original=userForMessage(message),snapshot=(message.snapshot??original?.snapshot) as {componentMode?:boolean;context?:ContextSelection}|undefined;
    if(isRetiredModel(historyModel(message))||original&&isRetiredModel(historyModel(original)))return false;
    return !!original&&!snapshot?.componentMode&&!/^b17d0000-0000-4000-8000-00000000000[123]$/.test(snapshot?.context?.skillRef?.id??'');
  }
  function retryMessage(message:Message,continuing=false){
    if(!canRetryMessage(message)||retryDisabledReason(message))return;
    runRequest(async isCurrent=>{
      const original=userForMessage(message);
      if(!original)throw new Error('找不到原始用户消息，请刷新历史。');
      const saving=conversation&&composerDrafts.pendingSave(conversation);
      if(saving)await saving;
      const retry=continuing?await call('chat.continue',{conversationId:message.conversationId,requestId:message.requestId}):await call('chat.retry',{conversationId:message.conversationId,userMessageId:original.id});
      if(!isCurrent())return;
      const pendingHistory = history(message.conversationId);
      revision.current++;
      setMessages(previous=>acceptRetryAttempt(previous,message.conversationId,retry,new Date().toISOString()));
      if (requestEvent.current.requestId !== retry.requestId || requestEvent.current.status !== 'terminal') {
        requestEvent.current = { scope: commandScope, requestId: retry.requestId, status: 'running' };
        setLocalRequest(retry.requestId);
      }
      await pendingHistory;
    });
  }
  const retryRef=useRef(retryMessage);
  useLayoutEffect(()=>{retryRef.current=retryMessage;});
  const onRowRetry=useCallback((message:Message,continuing?:boolean)=>retryRef.current(message,continuing),[]);
  const commandsDisabled=busy||uploading||materialBusy||!!running||!!activeWork||!!conversation?.archived;
  const projectDisabled=commandsDisabled||managerChat||!!conversationId&&!conversation;
  const [conflict,setConflict]=useState<{id:string|null}|null>(null);
  function openProjectDraft(id:string|null) {
    setConflict(null);
    if(onProjectChange)onProjectChange(id);else browseProject(id);
  }
  function changeProject(id:string|null,saveCopy=false) {
    if(projectDisabled||uploadLock.current||materialBusy||id===projectId)return;
    if(conversation){
      void run(async()=>{
        const saving=composerDrafts.pendingSave(conversation);
        await call('conversations.move',{id:conversation.id,expectedVersion:saving?await saving:conversation.version,projectId:id});
        report('所属项目已更新，输入和历史消息已保留。待发送的附件及引用请重新添加。');
      });
      return;
    }
    const nextKey=`${onProjectChange?'home':'new'}:${id??'none'}`;
    const sharedHarness=harness && state.harnesses?.some(item=>item.id===harness.id&&!item.archived&&item.versions.some(version=>version.version===harness.version&&version.hash===harness.hash));
    const action=composerDrafts.change(pendingKey,nextKey,input,model,sharedHarness?harness:null,saveCopy);
    if(action==='conflict'){setConflict({id});return;}
    openProjectDraft(id);
  }
  useComposeIntent(projectId,conversationId,!!onProjectChange,intent=>{
    if (intent.kind === 'example') {
      if (commandsDisabled || managerChat || retired) { report('请在空闲的普通对话中试用示例。'); return; }
      if (input || context.attachmentRefs?.length) report('已保留原有草稿，未填入示例。');
      else changeInput(intent.text);
      inputRef.current?.focus();
      return;
    }
    if(commandsDisabled||managerChat||retired){report('当前聊天无法添加引用，请在空闲的普通聊天中重试。');return;}
    try{
      if(intent.kind==='task'){
        const task=state.tasks.find(t=>t.id===intent.task.id&&t.projectId===projectId&&!t.deletedAt);
        if(!task)throw Error('待办已变更，请重新选择。');
        chooseContext(selectTask(context,task.id,true));
      }else{
        const doc=state.knowledge.find(k=>k.id===intent.knowledge.id&&k.projectId===projectId&&!k.removed);
        if(!doc||doc.version!==intent.knowledge.version)throw Error('资料已变更，请重新选择。');
        const selected=addContextReference(context,{kind:'knowledge',id:doc.id,version:doc.version});
        if(selected.knowledgeRefs.length>20)throw Error('最多选择 20 条资料，请先移除部分资料。');
        chooseContext(selected);
      }
      inputRef.current?.focus();
    }catch(error){report(error instanceof Error?error.message:String(error));}
  });
  const commandAvailability=useRef(commandsDisabled);commandAvailability.current=commandsDisabled||retired;
  function executeCommand(command:ComposerCommand){
    if(commandAvailability.current||uploadLock.current||materialBusy)return;
    if(command==='attach'){contextPickerRef.current?.upload();return;}
    if(command==='skill'||command==='plugin'){contextPickerRef.current?.open(command==='skill'?'skills':'plugins');return;}
    if(command==='model'){
      if(debate){report('双模型对抗会在发送时选择两个模型。');return;}
      if(!state.sources.some(source=>source.enabled&&source.models.length))go('设置','models');
      else setModelOpenRequest(value=>value+1);
      return;
    }
    browseProject(projectId);
  }
  const blockedContext=!discovery.intent&&!referenceIntent&&(missingTask||needsSkillTools||needsMcpTools);
  const attachments=useComposerAttachments({owner,scope:commandScope,value:context,onChange:chooseContext,onBusyChange:uploadBusy,disabled:retired||busy||materialBusy||!!running||!!activeWork||!!conversation?.archived});
  const suggestions=useComposerSuggestions({input,onInput:changeInput,inputRef,anchorRef:composerRef,owner,scope:commandScope,disabled:commandsDisabled||retired,management:managerChat,harness:selectedHarness,context,onContext:chooseContext,onInvokeSkill:invokeSkill,onCommand:executeCommand,onPlugin:id=>contextPickerRef.current?.open('plugins',id)});
  const collapsed = home && !discovery.open && !composer.active && !input && !hasReferences(context) && !context.calendarTasks &&
    !composerError && !attachments.error && !attachments.preparing && !conflict;
  async function submitWork(mode:'steer'|'queue') {
    if (!activeWork || (asked&&mode==='steer') || !input.trim() || conversation?.archived) return;
    const text = input;
    const inputId=crypto.randomUUID();
    if(mode==='queue')await call('chat.enqueue',{workId:activeWork.id,inputId,text});
    else await call('work.steer', { id:activeWork.id,inputId,text,...(workRunning?{interrupt:true}:{}) });
    if (currentId.current === conversationId && inputDrafts.get(pendingKey)===text) {
      changeInput('');
      requestAnimationFrame(()=>{
        if(document.activeElement===document.body) inputRef.current?.focus({preventScroll:true});
      });
    }
  }
  async function captureReference(isCurrent:()=>boolean){
    if(!referenceIntent||commandsDisabled||uploadLock.current)return;
    chatFeedback.clear(feedbackScope);
    if(referenceIntent.kind==='compose'){
      const name=referenceIntent.name?'《'+referenceIntent.name+'》':'';
      changeInput('新建资料'+name+'：');
      report('请在冒号后填写正文，按回车保存到“我的资料”。');
      requestAnimationFrame(()=>inputRef.current?.focus());
      return;
    }
    const replyId=referenceIntent.kind==='reply'?referenceReply(messages,conversationId)?.id:undefined;
    const doc=await call('knowledge.capture',{owner,text:input,replyId});
    if(!doc){report('已取消导入，未保存资料。');return;}
    const scope=doc.projectId?state.projects.find(project=>project.id===doc.projectId)?.name??'当前项目':'不在项目中';
    const category=doc.category??'未分类（未能自动判断，可在“我的资料”中编辑）';
    report('已保存到“我的资料” · '+doc.name+' · '+scope+' · '+category);
    if(draftKey(pendingKey)!==owner.draftKey||inputDrafts.get(pendingKey)!==input)return;
    composerDrafts.edit(pendingKey,'',true);
    if(isCurrent())setInput('');
  }
  function submitInput(interrupt=false) {
    if(discovery.intent){discovery.submit(runRequest);return;}
    if(referenceIntent){runRequest(captureReference);return;}
    if (activeWork) void run(()=>submitWork(interrupt?'steer':'queue'));
    else if (debate) setDebateTarget({});
    else runRequest(send);
  }
  async function sendRestoredDraft(draft: RestoredDraft, pair?: DebatePair) {
    if (!conversation || activeWork || running || conversation.archived) return;
    if (debate && !pair) { setDebateTarget({draft}); return; }
    const saving=composerDrafts.pendingSave(conversation);
    if(saving)await saving;
    await call('chat.send',{conversationId:conversation.id,restoredDraftId:draft.id,text:draft.text,
      ...(pair??{model}),context:emptyContext(),harness:managerChat?null:harness});
  }
  async function send(isCurrent: () => boolean, pair?: DebatePair) {
    if (activeWork || uploadLock.current || materialBusy || conversation?.archived || blockedContext || (managerChat&&!componentReady) || (!input.trim()&&!context.attachmentRefs?.length) || !validSendModel || running)
      return;
    const outgoingModels=pair??{model:validModel?model:null};
    const historyTransfer=shareKey&&shareChoice===shareKey&&previousSource&&destination?{...previousSource,destinationVersion:destination.configVersion}:undefined;
    if(discovery.open){
      await discovery.beforeSend();
      if(!isCurrent())return;
    }
    const saving=conversation&&composerDrafts.pendingSave(conversation);
    if(saving)await saving;
    const sent = await call('chat.send', { conversationId, text: input, ...outgoingModels, context, ...(discovery.routeHash?{discoveryRouteHash:discovery.routeHash}:{}), ...(historyTransfer?{historyTransfer}:{}), ...(invokedSkill.current?{invokedSkill:invokedSkill.current}:{}), owner, harness:managerChat?null:harness });
    if(isCurrent())discovery.reset();
    setShareChoice(null);
    const id = sent.conversationId;
    const sentContext={...context,attachmentRefs:[],knowledgeRefs:context.knowledgeRefs.filter(ref=>!summaryIds.has(ref.id))};
    const sameDraft=draftKey(pendingKey)===owner.draftKey&&(inputDrafts.get(pendingKey)??'')===input;
    if(!conversationId||sameDraft)pendingContexts.set(id,sentContext);
    if (!conversationId) {
      chatFeedback.move(feedbackScope,'conversation:'+id);
      pendingHarnesses.set(id, harness);
      composerDrafts.clearAfterSend(pendingKey,owner.draftKey,input);
      if (isCurrent()) openChat(id, newProjectId);
      return;
    }
    if(sameDraft)composerDrafts.edit(pendingKey,'',!managerChat);
    if (isCurrent()) {
      followLatest.current = true;
      if(sameDraft){invokedSkill.current=null;setInput('');setContext(sentContext);}
      if (requestEvent.current.requestId !== sent.requestId || requestEvent.current.status !== 'terminal') {
        requestEvent.current = { scope: commandScope, requestId: sent.requestId, status: 'running' };
        setLocalRequest(sent.requestId);
      }
    }
    if (isCurrent()) await history(id);
  }
  const {owners,workForReply,artifactsForReply,unboundArtifacts,guidanceByUser}=groupReplyWork(visibleMessages,works);
  const extras = new Map<string, ReactNode[]>();
  const unboundExtras: ReactNode[] = [];
  function addExtra(messageId: string | undefined, element: ReactNode) {
    if (!messageId) { unboundExtras.push(element); return; }
    const items = extras.get(messageId) ?? [];
    items.push(element);
    extras.set(messageId,items);
  }
  for (const p of state.pendingSkillRuns ?? []) {
    if (p.conversationId === conversationId) addExtra(owners.get(p.requestId)?.id,<div className="draft-card" aria-label="脚本运行确认" key={p.id}><h4>{p.skillName} · 单次运行</h4><pre>{JSON.stringify({script:p.path,args:p.args,interpreter:p.interpreter,cwd:p.projectRoot??p.outputDirectory,output:p.outputDirectory},null,2)}</pre><p className="notice">单进程，禁止创建子进程与访问网络。项目和已安装包只读，仅本次输出目录可写。需要子命令的脚本暂不支持此运行方式。</p><div className="actions"><Button type="button" className="primary" onClick={()=>void call('skills.approveRun',{id:p.id,digest:p.digest,approved:true}).catch(e=>report(e.message))}>运行一次</Button><Button type="button" onClick={()=>void call('skills.approveRun',{id:p.id,digest:p.digest,approved:false}).catch(e=>report(e.message))}>拒绝</Button></div></div>);
  }
  for (const draft of drafts) {
    const reply = visibleMessages.find(m => m.id === draft.messageId) ??
      ('requestId' in draft && owners.get(draft.requestId)?.id === `stream-${draft.requestId}` ? owners.get(draft.requestId) : undefined);
    addExtra(reply?.id,<DraftPreview onSelectTasks={()=>contextPickerRef.current?.open('tasks')} key={draft.id} draft={draft} readOnly={!!conversation?.archived} running={!!running} componentReady={componentReady}/>);
  }
  const hasMessages = visibleMessages.length > 0;
  useLayoutEffect(() => onHasMessages(hasMessages), [hasMessages, onHasMessages]);
  const showEmpty=(!conversationId||historyLoadedId===conversationId)&&!hasMessages&&!works.length&&!running&&!drafts.length&&!managerChat&&!conversation?.archived&&!(state.pendingSkillRuns??[]).some(p=>p.conversationId===conversationId);
  const draftControls = !managerChat && <div className={home ? 'composer-meta' : 'composer-draft-controls'}>
    <DraftSwitcher pendingKey={pendingKey} conversation={conversation} disabled={projectDisabled} onRestore={()=>{
      if(conversationId){
        setInput(inputDrafts.get(pendingKey)??'');
        setModel(pendingModels.has(pendingKey)?pendingModels.get(pendingKey)!:chatModel);
        setHarness(pendingHarnesses.has(pendingKey)?pendingHarnesses.get(pendingKey)!:conversation?.harness??null);
        chooseContext(pendingContexts.get(pendingKey)??emptyContext());
        setShareChoice(null);
        invokedSkill.current=null;
      }
      onRestore();
    }}/>
    {!retired&&(homeDate||context.taskIds.length>0||context.calendarTasks)&&<Hint label={scopeHint}>
      <span className="composer-calendar" role="group" aria-label={scopeHint}>
        <UnstyledButton type="button" aria-label="选择待办" disabled={commandsDisabled}
          onClick={()=>contextPickerRef.current?.open('tasks')}>{scopeLabel}</UnstyledButton>
        {!context.taskIds.length && <span aria-hidden="true">·</span>}
        {!context.taskIds.length&&<UnstyledButton type="button" aria-pressed={!!context.calendarTasks}
          disabled={commandsDisabled} onClick={()=>chooseContext({...context,calendarTasks:!context.calendarTasks,taskIds:[]})}>
          {context.calendarTasks?'取消全天':'总结全天'}
        </UnstyledButton>}
      </span>
    </Hint>}
  </div>;
  return <section className={onProjectChange ? 'chat new-chat' : 'chat'} aria-label={onProjectChange ? '新聊天' : '聊天'}>
    {debate && debateTarget && !running && !conversation?.archived && <DebateDialog
      text={debateTarget.draft?.text ?? input} attachments={debateTarget.draft ? undefined : context.attachmentRefs}
      initialModel={model} onClose={()=>setDebateTarget(null)}
      onSend={pair=>runRequest(isCurrent=>debateTarget.draft ? sendRestoredDraft(debateTarget.draft,pair) : send(isCurrent,pair))} />}
    {conflict&&<Modal title="目标项目已有草稿" onClose={()=>setConflict(null)} footerActions={<>
      <Button type="button" disabled={projectDisabled} onClick={()=>openProjectDraft(conflict.id)}>打开原稿</Button>
      <Button type="button" className="primary" disabled={projectDisabled} onClick={()=>changeProject(conflict.id,true)}>另存为新草稿</Button>
    </>}>
      <p>「{state.projects.find(p=>p.id===conflict.id)?.name??'不在项目中'}」已有未发送的内容。两份草稿都会保留，附件和引用留在原项目。</p>
    </Modal>}
    {feedback&&<div className="chat-feedback" role="status"><span>{feedback}</span><ActionIcon variant="subtle" size="sm" type="button" aria-label="关闭对话提示" onClick={()=>chatFeedback.clear(feedbackScope)}><Icon name="x" size="sm"/></ActionIcon></div>}
    {!onProjectChange && <ChatTranscript conversationId={conversationId} turns={turns} latestReply={latestReply} showEmpty={showEmpty}
      running={!!running} followLatest={followLatest} sourceMessageId={sourceMessageId} onSourceReached={onSourceReached}
      focusComposer={()=>inputRef.current?.focus({preventScroll:true})}>
      {showEmpty&&<Empty art="chat" title="想先处理什么？" />}
      {visibleMessages.map(m => {
        const original=userForMessage(m);
        return <Fragment key={m.role === 'assistant' && owners.get(m.requestId) ? 'reply-' + m.requestId : m.id}>
        <MessageRow m={m} work={workForReply.get(m.id)} model={messageModel(m.snapshot ?? original?.snapshot,state.sources)}
          waitingApproval={state.pendingSkillRuns?.some(p=>p.conversationId===conversationId&&p.requestId===m.requestId)}
          artifacts={artifactsForReply.get(m.id)} archived={conversation?.archived}
          showRetry={!workForReply.get(m.id)?.canResumeTimeLimit&&m.role==='assistant'&&(m.status==='complete'||(!conversation?.archived&&['failed','cancelled'].includes(m.status)))&&canRetryMessage(m)}
          retryReason={m.role==='assistant'?retryDisabledReason(m):undefined}
          showContinue={!!(!workForReply.get(m.id)?.canResumeTimeLimit&&!conversation?.archived&&m.status==='cancelled'&&m.continuable&&original?.id===latestUser?.id&&!isRetiredModel(historyModel(m)))}
          continueDisabled={!!(busy||running||workForReply.get(m.id)?.canResumeTimeLimit&&activeWork)} retryMessage={onRowRetry}
          resumeTimeLimit={workForReply.get(m.id)?.canResumeTimeLimit?id=>void run(()=>call('work.resume',{id})):undefined}>{extras.get(m.id)}</MessageRow>
        {m.role==='user'&&guidanceByUser.get(m.id)?.map(item=>
          <article key={item.id} className="message user work-guidance" aria-label="本轮引导">
            <div className="message-group">
              <div className="guidance-label">引导</div>
              <div className="message-content">{item.text}</div>
            </div>
          </article>)}
        </Fragment>;
      })}
      {historyLoadedId === conversationId && unboundExtras}
      {historyLoadedId === conversationId && <UnboundWorkFiles artifacts={unboundArtifacts} archived={conversation?.archived}/>}
    </ChatTranscript>}
    {conversation?.archived ? <div className="notice archived-chat-notice">
      <span>此聊天已归档，历史消息已保留。</span>
      <Button type="button" disabled={busy} onClick={() => void run(async () => {
        await call('conversations.archive', {id: conversation.id, expectedVersion: conversation.version, archived: false});
      })}>恢复聊天</Button>
    </div> : <div className="composer" ref={composer.ref} data-collapsed={home ? collapsed : undefined}
      onClick={collapsed ? () => inputRef.current?.focus() : undefined}>
      {retired && <p className="notice" role="status">{RETIRED_WORKFLOW_NOTICE}</p>}
      {discovery.panel(runRequest,commandsDisabled)}
      {discovery.intent&&<p className="notice" role="status">{discovery.intent.kind==='find'
        ?'仅在本机查找工作流，不发送消息。':'本次仅匹配并加载工作流，确认后再发送任务。'}</p>}
      {referenceIntent&&<p className="notice">{referenceIntent.kind==='import'
        ?'将从本机选择 Markdown 或 TXT 文件导入“我的资料”。'
        :'将保存到“我的资料”，仅在本机处理。'}</p>}
      {!retired && !canSubmit && !onProjectChange && !activeWork && <div className="composer-model-hint">
        <span>选择模型后即可开始对话</span>
        <UnstyledButton type="button" className="composer-model-action" onClick={() => go('设置', 'models')}>
          配置模型源<Icon name="arrow-right" size="sm" />
        </UnstyledButton>
      </div>}
      {conversation?.platformContextNotice&&!managerChat&&<p className="notice">{conversation.platformContextNotice}</p>}
      {missingTask&&<p className="notice">已选待办已移除或不在当前项目。<Button type="button" size="compact-sm" variant="subtle" disabled={commandsDisabled}
        onClick={()=>contextPickerRef.current?.open('tasks')}>重新选择待办</Button></p>}
      {!referenceIntent&&needsSkillTools&&<p className="notice">{managerSelected?'创建和导入需要支持工具的模型。请选择支持工具的模型后继续。':'所选 Skill 需要支持工具的模型。请先在模型源确认能力，或切换模型。'}</p>}
      {!referenceIntent&&needsMcpTools && <p className="notice">
        此模型不支持工具调用，请清除所选 MCP 工具后发送。
      </p>}
      {composerError && <div className="composer-error" role="alert">
        <span>{composerError.text}</span>
        <ActionIcon variant="subtle" size="sm" type="button" aria-label="关闭错误提示" onClick={() => dismissError(composerError)}><Icon name="x" size="sm" /></ActionIcon>
      </div>}
      {conversation&&<QueuedMessages key={'queue:'+conversation.id} conversation={conversation} canSend={!hasRetiredBinding(conversation)&&!retired&&!running&&!activeWork&&!busy}
        steerWorkId={!asked?activeWork?.id:undefined}
        onSendDraft={!retired&&(debate||validModel)&&(!managerChat||componentReady)?sendRestoredDraft:undefined}/>}
      {!retired && attachments.error && <div className="composer-error composer-attachment-error" role="alert">{attachments.error}</div>}
      {home && draftControls}
      <div className="composer-input" ref={composerRef}>
        {!home && draftControls}
        {componentActions&&componentSession&&<ComponentMaterials materials={componentSession.materials} disabled={commandsDisabled} onRemove={componentActions.remove}/>}
        {managerChat&&componentSessionLoaded&&!componentReady&&<div className="component-session-notice muted" role="status">
          <span>此引导对话已结束，请从插件页重新开始。</span>
          <Button type="button" variant="subtle" onClick={()=>go('插件')}>前往插件</Button>
        </div>}
        {!retired&&<ComposerAttachments attachments={context.attachmentRefs??[]} previews={attachments.previews} preparing={attachments.preparing} disabled={busy||materialBusy||!!running||!!activeWork||!!conversation?.archived} onRemove={attachments.remove}/>}
        <Textarea ref={inputRef} data-composer-paste aria-label="消息输入" {...suggestions.aria} disabled={busy} autosize minRows={collapsed ? 1 : 2} maxRows={8}
          placeholder={collapsed ? '问 AI 或安排今天…' : asked?'在此排队后续消息，在上方回答当前问题':activeWork?'输入后续消息，回车排队…' : '输入消息，@ 引用资料，/ 选择命令'} value={input}
          onPaste={e=>{if(hasPrivateMcpLink(e.clipboardData.getData('text/plain'))){e.preventDefault();report(MCP_ADDRESS_NOTICE);return}attachments.paste(e,(text,start,end)=>{const field=e.currentTarget,next=field.value.slice(0,start)+text+field.value.slice(end);changeInput(next);requestAnimationFrame(()=>{if(inputRef.current===field&&field.value===next)field.setSelectionRange(start+text.length,start+text.length);});});}}
          onChange={e=>{changeInput(e.currentTarget.value);suggestions.detect(e.currentTarget);}}
          onClick={e=>suggestions.detect(e.currentTarget)}
          onSelect={e=>suggestions.onSelect(e.currentTarget)}
          onBlur={suggestions.close}
          onKeyUp={e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key))suggestions.detect(e.currentTarget);}}
          onCompositionStart={suggestions.onCompositionStart}
          onCompositionEnd={e=>suggestions.onCompositionEnd(e.currentTarget)}
          onKeyDown={e=>{
            if(suggestions.onKeyDown(e))return;
            if(e.key==='Enter'){
              e.preventDefault();suggestions.close();
              if(e.altKey){
                const field=e.currentTarget,start=field.selectionStart,end=field.selectionEnd;
                const text=field.value.slice(0,start)+'\n'+field.value.slice(end);
                changeInput(text);
                requestAnimationFrame(()=>{if(inputRef.current===field&&field.value===text)field.setSelectionRange(start+1,start+1);});
              }else if(!e.repeat&&!busy&&activeWork&&input.trim()&&!conversation?.archived){
                const interrupt=e.metaKey||e.ctrlKey;
                if(!asked||!interrupt)submitInput(interrupt);
              }else if(!e.repeat&&!busy&&!uploadLock.current&&!materialBusy&&!blockedContext&&(input.trim()||context.attachmentRefs?.length)&&canSubmit&&!running&&!(managerChat&&!componentReady)&&!conversation?.archived)submitInput();
            }
          }}/>
        {suggestions.menu}
        <div className="composer-footer">
          {activeWork ? <WorkControls work={activeWork} hasText={!!input.trim()} busy={busy} onQueue={()=>submitInput()}
            onControl={action=>void run(()=>call(action,{id:activeWork.id}))}/> : <>
            {!retired&&<ContextPicker homeDate={homeDate} management={managerChat} componentActions={componentActions} controllerRef={contextPickerRef} scopeKey={commandScope} value={context} onChange={chooseContext} onInvokeSkill={invokeSkill} owner={owner} disabled={busy||uploading||materialBusy||!!running} onUpload={attachments.upload} onReference={attachments.reference}
              history={shareKey&&destinationName?{
                from:previousName,to:destinationName,pressed:shareChoice===shareKey,disabled:busy||!!conversation?.archived,
                onToggle:()=>setShareChoice(shareChoice===shareKey?null:shareKey)
              }:undefined}/>}
            {!managerChat && <>
              <div className="composer-picker">
                <Icon name="folder" size="sidebar" />
                <ProjectPicker width="content" disabled={projectDisabled} value={projectId} onChange={changeProject} />
              </div>
              <div className="composer-picker composer-harness">
                <Icon name={harness ? 'workflow' : 'messages-square'} size="sidebar" />
                <HarnessPicker projectId={projectId} width="content" value={harness} disabled={commandsDisabled}
                  onChange={value=>{discovery.reset();chooseHarness(value);}} />
              </div>
            </>}
            <div className="composer-model-controls">
            {debate ? <span className="composer-debate" role="status">发送时选择双模型</span>
            : onProjectChange && !state.sources.some(s => s.enabled && s.chatModelIds?.length) ? <UnstyledButton type="button" className="configure-model" onClick={() => go('设置', 'models')}>{state.sources.length ? '添加对话模型' : '配置模型源'}</UnstyledButton> : <ModelPicker openRequest={modelOpenRequest} width="content" value={model} onChange={next => { setShareChoice(null);setModel(next); pendingModels.set(pendingKey, next); }} disabled={busy} />}
            {running ? <Hint label={busy?'正在停止…':'停止'}><span className="hint-target"><ActionIcon type="button" className="primary send stop" aria-label="停止" disabled={busy} onClick={() => void run(async () => {
              await call('chat.cancel', { requestId: running });
            })}>
              {busy?<Icon name="loader-circle" />:<span className="stop-square" aria-hidden="true" />}
            </ActionIcon></span></Hint> : <Hint position="top-end" label="发送（Enter） · 换行（Option + Enter）"><span className="hint-target" tabIndex={busy || uploading || materialBusy || (managerChat&&!componentReady) || (!input.trim()&&!context.attachmentRefs?.length) || !canSubmit || blockedContext ? 0 : undefined}><ActionIcon type="button" className="primary send" aria-label="发送消息" disabled={busy || uploading || materialBusy || (managerChat&&!componentReady) || (!input.trim()&&!context.attachmentRefs?.length) || !canSubmit || blockedContext} onClick={()=>submitInput()}>
              <Icon name={busy ? 'loader-circle' : 'arrow-up'} />
            </ActionIcon></span></Hint>}
            </div>
          </>}
        </div>
      </div>
    </div>}

  </section>;
}
