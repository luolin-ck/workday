import type {ModelActivity,ModelRef,TokenUsage} from '../../shared/types';
import type {HarnessAgentNode,HarnessBinding,HarnessPlanNode,ModelProtocol,ReviewReport,WorkCandidate,WorkPlanStep,WorkUsage} from '../../shared/cowork';

export type ModelInputPart = {type:'text';text:string}|{type:'image';url:string};
export interface VisibleMessage {role:'user'|'assistant';content:ModelInputPart[]}
export interface RuntimeTool {
 name:string;description:string;parameters:Record<string,unknown>;effect:'read'|'draft'|'artifact'|'external';
 /** Local only. Interactive actions require fresh observations and one call per round. */
 interactiveGeneration?:string;
 /** Ask-for-input calls suspend their own batch until the user supplies the tool result. */
 requiresUserInput?:true;
}
export interface RuntimeToolCall {id:string;name:string;arguments:string}
export type NativeItem = Record<string,unknown>;
export interface MemoryGroup {id:string;scope:string;start:number;count:number;names:string[]}
export interface WorkingMemoryState {
 revision:number;groups:MemoryGroup[];accepted:Record<string,string>;pending?:Record<string,string>;rejection?:'MODEL_INPUT_REJECTED';
}
export type ResponseFallback='local'|'omit-store';
export interface ModelRoute {sourceId:string;sourceVersion:number;modelId:string;protocol:ModelProtocol}
/** Secrets only exist here for the duration of one main-process request. */
export interface ModelTurnInput {
 route:ModelRoute;baseUrl:string;secret:string;instructions:string;
 /** Main-process only. A link may abbreviate the wire input, never the local checkpoint. */
 responseChain?:{previousResponseId?:string;appendFrom?:number;onUnsupported:(mode:ResponseFallback)=>void};
 /** Some Responses gateways explicitly reject even the store field. */
 omitResponseStore?:true;
 /** Optional explicit limits for a budgeted evaluation request. */
 outputLimit?:number;reasoningEffort?:'low'|'medium'|'high';
 /** messages seeds an empty nativeHistory only; it is never prepended to nonempty history. */
 messages:VisibleMessage[];nativeHistory:NativeItem[];tools:RuntimeTool[];
 signal:AbortSignal;onDelta?:(text:string)=>void|Promise<void>;workingMemoryCandidate?:boolean;
 /** An explicitly requested HTML deliverable can use structured output after repeated CLI tool mismatches. */
 htmlRecovery?:true;
 /** Choose one allowed intent or a final answer via structured output, without live CLI tools. */
 toolRecovery?:true;
 onActivity?:(activity:ModelActivity)=>void|Promise<void>;
}
export interface ModelTurnResult {text:string;calls:RuntimeToolCall[];nativeOutput:NativeItem[];usage?:TokenUsage;providerRequestId?:string;responseId?:string;htmlDraft?:{name:string;content:string}}
export type ModelTurnRunner = (input:ModelTurnInput)=>Promise<ModelTurnResult>;
export interface ToolReceipt {
 key:string;callId:string;name:string;arguments:string;effect:RuntimeTool['effect'];
 origin?:'structured_html';
 status:'executing'|'waiting_user'|'complete'|'unknown';result?:string;
}
/** The host read this pinned built-in entry for the role. This is not a model tool call. */
export interface HostSystemEntryReceipt {id:string;version:number;hash:string;entry:string;total:number;pages:[number,number][]}
export interface AgentCheckpoint {
 planStepId?:string;revisionId?:string;
 awaiting?:{question:import('../../shared/cowork').WorkQuestion;callId:string;tabId?:string;answer?:string};
 route:ModelRoute;nativeHistory:NativeItem[];text:string;rounds:number;receipts:ToolReceipt[];
 pendingCalls?:RuntimeToolCall[];pendingOutput?:NativeItem[];pendingTools?:RuntimeTool[];completed:boolean;acceptedInputIds:string[];
 hostSystemEntry?:HostSystemEntryReceipt;
 cliToolCorrectionRound?:number;
 cliHtmlRecoveryRound?:number;
 toolRecoveryRound?:number;
 answerRecoveryRound?:number;
 pendingHtmlDraft?:boolean;
 workingMemory?:WorkingMemoryState;
}
export interface AgentLoopOptions {
 planStep?:HarnessAgentInput['step'];
 revision?:{id:string;context:VisibleMessage[]};
 watchModel?(controller:AbortController,accepted:readonly string[]):()=>void;
 route:ModelRoute;baseUrl:string;secret:string;instructions:string;messages:VisibleMessage[];
 tools:RuntimeTool[];signal:AbortSignal;usage:WorkUsage;
 operationScope:string;checkpoint?:AgentCheckpoint;runModel?:ModelTurnRunner;
 workingMemory?:boolean;initialWorkingMemory?:WorkingMemoryState;
 htmlRequested?:()=>boolean;
 pageToolResult?:(result:string,call:RuntimeToolCall,tool:RuntimeTool,signal:AbortSignal)=>Promise<string>;
 hydrateHistory?:(history:NativeItem[],signal:AbortSignal)=>Promise<NativeItem[]>;
 /** Must commit before each API request/tool dispatch and each settled result. */
 persist:(state:AgentCheckpoint,usage:WorkUsage)=>Promise<void>;
 authorize:()=>void|Promise<void>;
 executeTool:(call:RuntimeToolCall,args:Record<string,unknown>,operationKey:string,signal:AbortSignal)=>Promise<string>;
 /** Host-owned stages; the request's exact tool set remains fixed for its whole batch. */
 hostSystemEntry?:HostSystemEntryReceipt;
 prepare?:(state:AgentCheckpoint)=>Promise<{instructions:string;tools:RuntimeTool[];allowWorkingMemory?:boolean}>;
 authorizeTool?:(call:RuntimeToolCall,args:Record<string,unknown>)=>Promise<void>;
 validateComplete?:(state:AgentCheckpoint)=>Promise<void>;
 initialHistory?:NativeItem[];
 onDelta?:(text:string)=>void|Promise<void>;
 onRejectedDraft?:()=>Promise<void>;
 onActivity?:ModelTurnInput['onActivity'];
 /** Peek unaccepted inputs. Append native messages AND IDs, then persist atomically.
  * Host marks inbox entries applied in that same persist transaction, never in takeInput. */
 takeInput?:()=>Promise<{id:string;message:VisibleMessage}[]>;
}
export interface AgentLoopResult {text:string;state:AgentCheckpoint;usage:WorkUsage}
export interface HarnessCheckpoint {
 /** Pin the branch before either the planner or the author starts. */
 decision?:'direct'|'plan';
 /** A read-only reflection completes in the planner, without an author. */
 reflection?:true;
 /** Private paired outputs. At index 0 these are the independent drafts, at index 1+ the revisions. */
 debate?:[string,string];
 plan?:WorkPlanStep[];
 index:number;loop?:{nodeId:string;iteration:number;index:number};
 candidate?:WorkCandidate;review?:ReviewReport;completed:boolean;
}
export interface HarnessAgentInput {
 debate?:[string,string];
 step?:{id:string;last:boolean;context:string};
 node:HarnessAgentNode|(HarnessPlanNode&{instructions:string});nodeRunId:string;iteration:number;goal:string;
 candidate?:WorkCandidate;review?:ReviewReport;
}
export interface HarnessRuntimeEvent {type:'node_started'|'node_completed'|'loop_started'|'loop_completed'|'verification'|'step_started'|'step_completed';nodeId:string;iteration:number;message:string}
export interface HarnessRunOptions {
 goalPlanning?:{
  force:boolean;instructions:string;
  resolve:(candidate:WorkCandidate)=>Promise<{plan:WorkPlanStep[]}|{reply:WorkCandidate}>;
 };
 scheduled?:boolean;
 binding:HarnessBinding;goal:string;signal:AbortSignal;checkpoint?:HarnessCheckpoint;
 persist:(state:HarnessCheckpoint,event?:HarnessRuntimeEvent)=>Promise<void>;
 authorize:()=>void|Promise<void>;
 runDebate?(input:{iteration:1|2;previous?:[string,string]}):Promise<[string,string]>;
 runAgent:(input:HarnessAgentInput)=>Promise<WorkCandidate>;
 verify:(candidate:WorkCandidate|undefined,review:ReviewReport|undefined)=>Promise<{valid:boolean;errors:string[]}>;
}
export interface HarnessRunResult {status:'completed'|'waiting_user';checkpoint:HarnessCheckpoint;reason?:string}
/** Runtime module exports frozen for integration:
 * model-adapter.ts: runModelTurn(input), toNativeMessages(protocol, messages),
 * appendToolResults(protocol, calls, results): NativeItem[] (results are string[], paired by index)
 * agent-loop.ts: runAgentLoop(options)
 * harness-validator.ts: validateHarness(graph): HarnessValidation, harnessHash(graph): string,
 * builtinHarnesses(): HarnessDefinition[] (stable built-in IDs with immutable published versions; no side effects)
 * graph-runner.ts: runHarness(options)
 * Implementations are owned by the runtime specialist, contracts by the integrator.
 */
export interface RoleModelBinding {nodeId:string;model:ModelRef;sourceVersion:number;protocol:ModelProtocol}
