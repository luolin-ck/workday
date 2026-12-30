import type {ContextSelection,Entity,ModelRef} from './types';

/** Portable configuration only. No provider credentials or private model history. */
export type ModelProtocol = 'responses' | 'chat-completions' | 'codex-cli';
export type ExecutionScope = 'personal'|'project'|'schedule';
export interface ExecutionPolicy {version:1|2;compactCatalog:boolean;discovery:boolean;feedback:boolean;memory:boolean}
export interface ExecutionRule {model:ModelRef;scope:ExecutionScope;policy:ExecutionPolicy}
export const BASE_EXECUTION_POLICY:ExecutionPolicy={version:1,compactCatalog:false,discovery:false,feedback:false,memory:false};
/** Historical graph field kept only to validate immutable snapshots. */
export interface WorkBudget {maxModelCalls:number;maxToolCalls:number;maxDurationMs:number;maxAgentRounds:number}
export const BUILTIN_HARNESS_IDS={
 standard:'e922a8bc-0131-4ac2-b6e4-51fa28aba101',
 // Retired. Only known v1 references may resolve to the new review flow.
 iteration:'e922a8bc-0131-4ac2-b6e4-51fa28aba102',
 adversarial:'e922a8bc-0131-4ac2-b6e4-51fa28aba103',
 // Retired. Reserve this identity for exact legacy reference checks.
 knowledge:'e922a8bc-0131-4ac2-b6e4-51fa28aba104'
} as const;
export interface HarnessAgentNode {id:string;type:'agent'|'review';label:string;instructions:string;model:ModelRef|null;rubric?:'evidence'}
export interface HarnessLoopNode {id:string;type:'loop';label:string;mode:'exact'|'at_most';iterations:number;body:HarnessAgentNode[]}
export interface HarnessVerifyNode {id:string;type:'verify';label:string}
export interface HarnessDecisionNode {id:string;type:'decision';label:string}
export interface HarnessPlanNode {id:string;type:'plan';label:string}
export interface HarnessDebateNode {id:'debate';type:'debate';label:string;iterations:2}
export type HarnessNode = HarnessDebateNode | HarnessDecisionNode | HarnessPlanNode | HarnessAgentNode | HarnessLoopNode | HarnessVerifyNode;
export interface HarnessGraph {nodes:HarnessNode[];budget?:WorkBudget}
export interface HarnessRef {id:string;version:number;hash:string}
export function isDebateHarness(ref?:HarnessRef|null):boolean {
 return ref?.id===BUILTIN_HARNESS_IDS.adversarial&&ref.version===3;
}
export function contextForComponent(context:ContextSelection):ContextSelection{
 return context.knowledgeRefs.length?{...context,knowledgeRefs:[]}:context;
}
export interface HarnessVersion {version:number;hash:string;graph:HarnessGraph;publishedAt:string}
export interface HarnessIssue {nodeId?:string;message:string}
export interface HarnessValidation {valid:boolean;hash:string;issues:HarnessIssue[]}
export interface HarnessTrial extends HarnessValidation {trace:{nodeId:string;iteration:number;role:string}[]}
export interface HarnessDefinition extends Entity {
 source?:'builtin'|'user'|'global'|'project';readOnly?:boolean;
 name:string;description:string;builtin:boolean;archived:boolean;versions:HarnessVersion[];
 draft:HarnessGraph|null;validatedHash?:string;trialHash?:string;
}
export interface HarnessBinding {ref:HarnessRef;name:string;graph:HarnessGraph}
export type WorkStatus = 'running'|'paused'|'waiting_user'|'completed'|'failed'|'stopped'|'interrupted'|'budget_exhausted';
export interface WorkUsage {modelCalls:number;toolCalls:number;inputTokens?:number;outputTokens?:number}
export interface WorkArtifactValidation {status:'pending'|'valid'|'invalid';checks:string[];errors:string[];checkedAt?:string}
export interface WorkArtifact {
 id:string;workId:string;name:string;revision:number;mime:'text/html'|'text/markdown'|'text/plain';
 relativePath:string;bytes:number;sha256:string;createdAt:string;validation:WorkArtifactValidation;
}
export interface WorkEvent {seq:number;at:string;type:string;message:string;nodeId?:string;iteration?:number;attempt?:number}
export interface WorkInput {id:string;text:string;revision:number;createdAt:string;applied:boolean}
export interface WorkAlignment {summary:string;constraints:string[];criteria:string[];assumption?:string;revision:number}
export interface WorkQuestion {id:string;kind:'question'|'browser_login'|'goal_confirm'|'goal_clarify';prompt:string;options:string[];allowText:boolean}
export interface WorkPlanStep {id:string;title:string;status:'pending'|'running'|'completed'}
export interface DeliverableSpec {format:'answer'|'html'|'markdown'|'text';required:boolean}
/** Renderer-safe projection. Runtime checkpoints and API history stay in the main process. */
export interface WorkSession {
 question?:WorkQuestion;
 alignment?:WorkAlignment;
 canResumeTimeLimit?:boolean;
 id:string;conversationId:string;requestId:string;userMessageId:string;assistantMessageId:string;
 goal:string;revision:number;epoch:number;status:WorkStatus;createdAt:string;updatedAt:string;
 harness:HarnessBinding;model:ModelRef;opponent?:ModelRef;sourceVersion:number;projectId:string|null;
 deliverable:DeliverableSpec;usage:WorkUsage;events:WorkEvent[];inbox:WorkInput[];
 currentNodeId?:string;iteration?:number;stopReason?:string;artifacts:WorkArtifact[];plan?:WorkPlanStep[];
}
export type ReviewCheck={pass:true;evidence:string}|{pass:false;evidence:string;fix:string};
export interface ReviewReport {
 candidateHash:string;verdict:'pass'|'revise';findings:{message:string;evidence:string}[];
 checks?:Record<'requirements'|'correctness'|'edgeCases',ReviewCheck>;
}
export interface WorkCandidate {text:string;hash:string;artifacts:{id:string;sha256:string}[]}
