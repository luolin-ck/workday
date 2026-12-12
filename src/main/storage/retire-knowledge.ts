import type {HandbookCase} from '../../shared/handbook';
import type {Conversation,Schedule} from '../../shared/types';
import type {ClaimRecord,SourceRecord} from '../cowork/handbook';
import type {Store} from './store';

// Run inside the upgrade/restore transaction. Old chat messages and work receipts are the source of truth.
export function retireLegacyKnowledge(store:Store) {
 const oldIds=new Set(store.list<{id:string}>('knowledge').map(item=>item.id));
 for(const id of oldIds)store.remove('knowledge',id);
 for(const table of ['conversations','schedules'] as const){
  for(const row of store.list<Conversation|Schedule>(table)){
   if(!row.context?.knowledgeRefs?.length)continue;
   const refs=row.context.knowledgeRefs.filter(ref=>!oldIds.has(ref.id));
   if(refs.length===row.context.knowledgeRefs.length)continue;
   const update={...row,version:row.version+1,updatedAt:new Date().toISOString(),context:{...row.context,knowledgeRefs:refs}};
   if('enabled' in row&&row.enabled)
    Object.assign(update,{enabled:false,status:'paused',pauseReason:'原来选用的知识资料已移除，请重新选择知识条目',nextRunAt:null,nextSlot:null});
   store.put(table,update);
  }
 }
 const withheld=new Set<string>();
 for(const claim of store.list<ClaimRecord>('handbookClaims')){
  if(claim.status==='rejected')for(const group of claim.supports)withheld.add(group.principalId??group.sourceIds[0]);
  store.remove('handbookClaims',claim.id);
 }
 const retainedCases=new Set<string>();
 for(const source of store.list<SourceRecord>('handbookSources')){
  if(source.withdrawn||withheld.has(source.id)){
   retainedCases.add(source.caseId);
   if(!source.withdrawn)store.put('handbookSources',{...source,withdrawn:true,quote:''});
  }else store.remove('handbookSources',source.id);
 }
 for(const c of store.list<HandbookCase>('handbookCases')){
  if(retainedCases.has(c.id))store.put('handbookCases',{id:c.id,projectId:c.projectId,version:c.version,createdAt:c.createdAt,updatedAt:c.updatedAt,title:'',deliverable:'',conversationIds:[]});
  else store.remove('handbookCases',c.id);
 }
 for(const row of store.list<{id:string}>('handbookPredictions'))store.remove('handbookPredictions',row.id);
 for(const setting of store.list<{id:string}>('settings'))if(setting.id.startsWith('handbook-extraction:v3.1:'))store.remove('settings',setting.id);
}
