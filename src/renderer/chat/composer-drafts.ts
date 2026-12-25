import type {DraftBridge} from '../../shared/composer-drafts';
import {emptyContext} from '../../shared/types';
import type {ContextSelection,Conversation,ModelRef} from '../../shared/types';
import type {Call} from '../shared/feedback';
import type {HarnessRef} from '../../shared/cowork';

interface SavedDraft {
  owner: string;
  text: string;
  recovered?: boolean;
  context?: ContextSelection;
  model?: ModelRef | null;
  harness?: HarnessRef | null;
}

export function hasReferences(value?:ContextSelection) {
  return !!value && Boolean(value.taskIds.length || value.knowledgeRefs.length || value.skillRef ||
    value.mcpRefs.length || value.conversationRefs?.length || value.attachmentRefs?.length || value.pluginRefs?.length);
}

// Draft recovery stores only text. Explicit references belong to the current
// conversation, while unsent attachment tokens belong to a single draft.
export function createComposerDrafts(bridge?:DraftBridge) {
  const inputDrafts=new Map<string,string>();
  const pendingContexts=new Map<string,ContextSelection>();
  type Save={projectId:string|null;context:ContextSelection;ready?:Promise<number>;version:number;failed?:boolean};
  const saves=new Map<string,Save>();
  const owners=new WeakMap<NonNullable<ContextSelection['attachmentRefs']>,string>();
  const singleUse=new WeakMap<ContextSelection['knowledgeRefs'],{owner:string;refs:ContextSelection['knowledgeRefs']}>();
  const scopeOf=(c:Conversation)=>JSON.stringify([c.id,c.projectId]);
  // Only the current conversation can restore references. Draft text and
  // attachment tokens have a separate lifetime, including after project moves.
  function selection(conversation:Conversation|undefined,draft:ContextSelection){
    if(!conversation?.continuity||conversation.componentMode)return draft;
    const save=saves.get(conversation.id);
    const live=save?.projectId===conversation.projectId&&(save.ready||save.version>conversation.version||save.failed&&save.version===conversation.version)
      ?save.context:conversation.context;
    const once=singleUse.get(draft.knowledgeRefs);
    const selected=once?.owner===scopeOf(conversation)?{...live,knowledgeRefs:[...live.knowledgeRefs,...once.refs]}:live;
    return draft.attachmentRefs?.length&&owners.get(draft.attachmentRefs)===scopeOf(conversation)
      ?{...selected,attachmentRefs:draft.attachmentRefs}:selected;
  }
  function pendingSave(conversation:Conversation){
    if(!conversation.continuity||conversation.componentMode)return;
    const save=saves.get(conversation.id);
    return save?.projectId===conversation.projectId?save.ready:undefined;
  }
  async function choose(key:string,conversation:Conversation|undefined,context:ContextSelection,call:Call,summaryIds?:ReadonlySet<string>){
    pendingContexts.set(key,context);
    if(!conversation?.continuity||conversation.componentMode||conversation.id!==key)return;
    const {id,projectId,version}=conversation;
    if(context.attachmentRefs?.length)owners.set(context.attachmentRefs,scopeOf(conversation));
    const {attachmentRefs,...references}=context;
    const {attachmentRefs:originalFiles,...current}=selection(conversation,context);
    if(summaryIds?.size){
      const refs=context.knowledgeRefs.filter(ref=>summaryIds.has(ref.id));
      if(refs.length)singleUse.set(context.knowledgeRefs,{owner:scopeOf(conversation),refs});
      references.knowledgeRefs=references.knowledgeRefs.filter(ref=>!summaryIds.has(ref.id));
      current.knowledgeRefs=current.knowledgeRefs.filter(ref=>!summaryIds.has(ref.id));
    }
    if(JSON.stringify(current)===JSON.stringify(references))return;
    // Each successful conversations.context write advances the conversation
    // version. Chain rapid edits so the last click survives even after navigation.
    const previous=saves.get(id);
    const prior=previous?.projectId===projectId?previous:undefined;
    const save:Save={projectId,context:references,version};
    saves.set(id,save);
    save.ready=(async()=>{
      // One stale reference can prevent a partial removal from being saved.
      // Keep the user's edits and let the next complete selection be validated.
      if(prior?.ready)await prior.ready.catch(()=>{});
      save.version=Math.max(version,prior?.version??version);
      const updated=await call('conversations.context',{id,expectedVersion:save.version,context:references});
      return updated.version;
    })();
    try{save.version=await save.ready;}
    catch(error){save.failed=true;throw error;}
    finally{delete save.ready;}
  }
  const pendingModels=new Map<string,ModelRef|null>();
  const pendingHarnesses=new Map<string,HarnessRef|null>();
  const draftOwners=new Map<string,string>();
  const alternatives=new Map<string,SavedDraft[]>();
  const saved=(key:string)=>alternatives.get(key)??[];
  const listeners=new Set<()=>void>();
  const failed=new Set<string>();
  let revision=0,recovery:Promise<void>|undefined;
  const subscribe=(notify:()=>void)=>{listeners.add(notify);return ()=>{listeners.delete(notify);};};
  const version=()=>revision;
  const emit=()=>{revision++;listeners.forEach(notify=>notify());};
  const unavailable=(scope:string)=>failed.has('*')||failed.has(scope);
  function status(scope:string,ok:boolean){
    if(ok===!failed.has(scope))return;
    if(ok)failed.delete(scope);else failed.add(scope);
    emit();
  }
  function recover(){
    return recovery??=(async()=>{
      if(!bridge)return;
      try{
        const result=await bridge({kind:'list'});
        if(!result.ok){status('*',false);return;}
        for(const {scope,owner,text} of result.entries??[]){
          if(draftOwners.get(scope)===owner||saved(scope).some(item=>item.owner===owner))continue;
          alternatives.set(scope,[...saved(scope),{owner,text,recovered:true,context:emptyContext()}]);
        }
        if(result.entries?.length)emit();
      }catch{status('*',false);}
    })();
  }
  function write(scope:string,owner:string,text:string){
    if(!bridge)return;
    void bridge({kind:'write',scope,owner,text}).then(result=>status(scope,result.ok),()=>status(scope,false));
  }
  function edit(key:string,text:string,persist=true){
    inputDrafts.set(key,text);
    if(persist)write(key,draftKey(key),text);
  }
  function discardRecovered(key:string,owner:string){
    if(!saved(key).some(d=>d.owner===owner&&d.recovered))return;
    alternatives.set(key,saved(key).filter(d=>d.owner!==owner));
    write(key,owner,'');
    emit();
  }
  function draftKey(key:string) {
    if(!draftOwners.has(key))draftOwners.set(key,crypto.randomUUID());
    return draftOwners.get(key)!;
  }
  function occupied(key:string) {
    return !!inputDrafts.get(key)||hasReferences(pendingContexts.get(key));
  }
  function clear(key:string) {
    inputDrafts.delete(key);
    pendingContexts.delete(key);
    pendingModels.delete(key);
    pendingHarnesses.delete(key);
    draftOwners.delete(key);
  }
  function store(key:string) {
    if(occupied(key)){
      const draft={owner:draftKey(key),text:inputDrafts.get(key)??'',context:pendingContexts.get(key),
        model:pendingModels.get(key),harness:pendingHarnesses.get(key)};
      alternatives.set(key,[draft,...saved(key)]);
    }
    clear(key);
  }
  function restore(key:string,owner:string,conversation?:Conversation) {
    const draft=saved(key).find(item=>item.owner===owner);
    if(!draft)return;
    store(key);
    const remaining=saved(key).filter(item=>item.owner!==owner);
    if(remaining.length)alternatives.set(key,remaining);else alternatives.delete(key);
    draftOwners.set(key,owner);
    inputDrafts.set(key,draft.text);
    // A conversation owns its current references. Switching draft text must
    // neither clear them nor grant an earlier draft's selection again.
    if(conversation?.continuity&&!conversation.componentMode&&conversation.id===key)
      pendingContexts.set(key,selection(conversation,draft.context??emptyContext()));
    else if(draft.context)pendingContexts.set(key,draft.context);
    if(draft.model!==undefined)pendingModels.set(key,draft.model);
    if(draft.harness!==undefined)pendingHarnesses.set(key,draft.harness);
  }
  function clearAfterSend(key:string,owner:string,sentText?:string) {
    if(draftOwners.get(key)!==owner)return;
    const current=inputDrafts.get(key)??'';
    write(key,owner,'');
    // A newly created conversation now owns this UUID. If a user continued
    // typing while the request was in flight, use a fresh owner for the edit.
    if(sentText!==undefined&&current!==sentText&&current){
      pendingContexts.delete(key);
      draftOwners.delete(key);
      write(key,draftKey(key),current);
      return;
    }
    clear(key);
    const next=saved(key).find(item=>!item.recovered);
    if(next)restore(key,next.owner);
  }
  function change(from:string,to:string,text:string,model:ModelRef|null,harness:HarnessRef|null,saveCopy=false) {
    if(from===to||!text)return 'open';
    const conflict=occupied(to);
    if(conflict&&!saveCopy)return 'conflict';
    const copy=conflict||hasReferences(pendingContexts.get(from));
    if(!copy)clearAfterSend(from,draftKey(from));
    store(to);
    edit(to,text);
    pendingModels.set(to,model);
    pendingHarnesses.set(to,harness);
    return copy?'copy':'move';
  }
  function detachSkill(id:string) {
    for (const [key,context] of pendingContexts)
      if (context.skillRef?.id===id) pendingContexts.set(key,{...context,skillRef:null});
    for (const drafts of alternatives.values()) for (const draft of drafts)
      if (draft.context?.skillRef?.id===id) draft.context={...draft.context,skillRef:null};
    emit();
  }
  return {edit,recover,subscribe,version,unavailable,discardRecovered,inputDrafts,pendingContexts,pendingModels,pendingHarnesses,draftKey,change,restore,saved,clearAfterSend,detachSkill,selection,choose,pendingSave};
}

export const composerDrafts=createComposerDrafts(typeof window!=='undefined'?window.workday?.draft:undefined);
