import {useEffect,useRef,useState} from 'react';
import type {Skill} from '../../shared/types';
import {useApp} from '../shared/ui';
/** Scope comes from the current composer, never from a last-opened project. */
export function useSkillCatalog(projectId:string|null){
 const {state,call,report}=useApp(),latest=useRef({call,report});latest.current={call,report};
 const [catalog,setCatalog]=useState<{scope:string|null;items:Skill[]}>({scope:projectId,items:[]});
 const revision=JSON.stringify([state.skills.map(s=>[s.id,s.version,s.enabled]),state.plugins.map(p=>[p.id,p.version,p.enabled])]);
 useEffect(()=>{let live=true;void latest.current.call('skills.catalog',{projectId}).then(value=>{if(live)setCatalog({scope:projectId,items:value.skills});}).catch(error=>{if(live){setCatalog({scope:projectId,items:[]});latest.current.report(error.message);}});return()=>{live=false;};},[projectId,revision]);
 return catalog.scope===projectId?catalog.items:[];
}
