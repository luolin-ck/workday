import {useEffect,useRef,useState} from 'react';
import type {Skill} from '../../shared/types';
import {useApp} from '../shared/ui';
import type {Call} from '../shared/feedback';
import type {Operations} from '../../shared/api';
// The picker and @ suggestions mount together. Only share the in-flight scan
// so changes to project files are still detected on the next refresh.
const pending=new WeakMap<Call,Map<string,Promise<Operations['skills.catalog']['output']>>>();
function catalogRequest(call:Call,projectId:string|null,revision:string){
 let queries=pending.get(call);
 if(!queries){queries=new Map();pending.set(call,queries);}
 const key=JSON.stringify([projectId,revision]);
 const current=queries.get(key);
 if(current)return current;
 const result=call('skills.catalog',{projectId}).finally(()=>queries.delete(key));
 queries.set(key,result);
 return result;
}
/** Scope comes from the current composer, never from a last-opened project. */
export function useSkillCatalog(projectId:string|null){
 const {state,call,report}=useApp(),latest=useRef({call,report});latest.current={call,report};
 const [catalog,setCatalog]=useState<{scope:string|null;items:Skill[]}>({scope:projectId,items:[]});
 const revision=JSON.stringify([state.skills.map(s=>[s.id,s.version,s.enabled]),state.plugins.map(p=>[p.id,p.version,p.enabled])]);
 useEffect(()=>{let live=true;void catalogRequest(latest.current.call,projectId,revision).then(value=>{if(live)setCatalog({scope:projectId,items:value.skills});}).catch(error=>{if(live){setCatalog({scope:projectId,items:[]});latest.current.report(error.message);}});return()=>{live=false;};},[projectId,revision]);
 return catalog.scope===projectId?catalog.items:[];
}
