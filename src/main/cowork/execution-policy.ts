import {BASE_EXECUTION_POLICY,type ExecutionPolicy,type ExecutionRule,type ExecutionScope} from '../../shared/cowork';
import type {ModelRef} from '../../shared/types';
import type {Store} from '../storage/store';
import {requireThat} from '../validation';

const settingsId='execution-policies';
const defaultsId='execution-policy-defaults';

export function executionDefaults(store:Store,compactDefault:boolean):ExecutionPolicy {
 const saved=store.get<{id:string;policy:ExecutionPolicy}>('settings',defaultsId);
 return saved?.policy??(compactDefault?{...BASE_EXECUTION_POLICY,version:2,compactCatalog:true}:BASE_EXECUTION_POLICY);
}
export function setExecutionDefaults(store:Store,policy:ExecutionPolicy) {
 store.put('settings',{id:defaultsId,policy});
 return policy;
}

export function executionRules(store:Store):ExecutionRule[] {
 return store.get<{id:string;rules:ExecutionRule[]}>('settings',settingsId)?.rules??[];
}
function matches(rule:ExecutionRule,model:ModelRef,scope:ExecutionScope) {
 return rule.scope===scope && rule.model.sourceId===model.sourceId && rule.model.modelId===model.modelId;
}
export function setExecutionRule(store:Store,model:ModelRef,scope:ExecutionScope,policy:ExecutionPolicy|null) {
 const rules=executionRules(store).filter(rule=>!matches(rule,model,scope));
 if(policy)rules.push({model,scope,policy});
 requireThat(rules.length<=1000,'执行策略数量超过上限','LIMIT');
 store.put('settings',{id:settingsId,rules});
 return rules;
}
export function selectExecutionPolicy(rules:ExecutionRule[],model:ModelRef,scope:ExecutionScope,defaults:ExecutionPolicy):ExecutionPolicy {
 return rules.find(rule=>matches(rule,model,scope))?.policy??defaults;
}
export function policyRoleIdentity(legacyTuple:unknown[],policy:ExecutionPolicy):string {
 return JSON.stringify(policy.version===1?legacyTuple:[...legacyTuple,'execution-v2',policy.compactCatalog,policy.discovery,policy.feedback,policy.memory]);
}
