import {randomUUID} from 'node:crypto';
import type {CodexTurn} from '../../src/main/chat/codex-app-server';
import type {ModelTurnInput,ModelTurnResult,ModelTurnRunner,RuntimeToolCall} from '../../src/main/cowork/runtime-contracts';
import type {TokenUsage} from '../../src/shared/types';
import {projectInstructions} from '../../src/main/knowledge/project-summaries';
import {articleInstructions} from '../../src/main/knowledge/articles';
import {memoryInstructions} from '../../src/main/cowork/knowledge-memory';

/** Legacy test-script facade only. Production receives real native model turns;
 * onTool suspends this script until AgentLoop validates, executes and pairs its result. */
export function createTurnFixture(){
 const nativeUser=(input:ModelTurnInput)=>{const last=[...input.nativeHistory].reverse().find(m=>m.role==='user');const content=last?.content;if(typeof content==='string')return [{type:'text' as const,text:content}];return Array.isArray(content)?content.map((p:any)=>p.type==='input_image'||p.type==='image_url'?{type:'image' as const,url:typeof p.image_url==='string'?p.image_url:p.image_url.url}:{type:'text' as const,text:p.text}):[];};
 const turns:CodexTurn[]=[],nativeTurns:Omit<ModelTurnInput,'signal'|'onDelta'|'onActivity'|'responseChain'>[]=[];
 let respond:(turn:CodexTurn)=>void|Promise<void>=turn=>turn.onDelta('Synthetic reply');
 let memoryReply:typeof respond;
 type Driver={input:ModelTurnInput;text:string;usage?:TokenUsage;resolve:(v:ModelTurnResult)=>void;reject:(e:unknown)=>void;accept?:(v:string)=>void;rejectTool?:(e:unknown)=>void;call?:RuntimeToolCall};
 const pending=new Map<string,Driver>();
 const native=(d:Driver,calls:RuntimeToolCall[])=>d.input.route.protocol==='responses'?[...(d.text?[{type:'message',role:'assistant',content:[{type:'output_text',text:d.text}]}]:[]),...calls.map(c=>({type:'function_call',call_id:c.id,name:c.name,arguments:c.arguments}))]:[{role:'assistant',content:d.text||null,...(calls.length?{tool_calls:calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:c.arguments}}))}:{})}];
 const settle=(d:Driver,calls:RuntimeToolCall[])=>d.resolve({text:d.text,calls,nativeOutput:native(d,calls),...(d.usage?{usage:d.usage}:{})});
 const run:ModelTurnRunner=async input=>new Promise<ModelTurnResult>((resolve,reject)=>{
  const memory=input.instructions===memoryInstructions||input.instructions===articleInstructions||input.instructions===projectInstructions;
  if(memory&&!memoryReply){resolve({text:'[]',calls:[],nativeOutput:[]});return;}
  const {signal:_signal,onDelta:_onDelta,onActivity:_onActivity,responseChain:_chain,...snapshot}=input;if(!memory)nativeTurns.push(structuredClone(snapshot));
  if(input.tools.length===1&&input.tools[0].name==='workday_skill_read'){
   const schema=input.tools[0].parameters as any,skillId=schema.properties?.skillId?.enum?.[0];
   if(skillId){const call={id:randomUUID(),name:'workday_skill_read',arguments:JSON.stringify({skillId,path:'SKILL.md'})},d={input,text:'',resolve,reject};resolve({text:'',calls:[call],nativeOutput:native(d,[call])});return;}
  }
  const output=[...input.nativeHistory].reverse().find(v=>v.type==='function_call_output'||v.role==='tool');
  const callId=String(output?.call_id??output?.tool_call_id??'');let d=pending.get(callId);
  if(d){pending.delete(callId);d.input=input;d.resolve=resolve;d.reject=reject;d.text='';d.usage=undefined;const accept=d.accept;delete d.accept;delete d.call;accept?.(String(output?.output??output?.content??''));return;}
  d={input,text:'',resolve,reject};const driver=d;
  const turn:CodexTurn={directory:'',conversationId:randomUUID(),sourceId:input.route.sourceId,sourceVersion:input.route.sourceVersion,baseUrl:input.baseUrl,secret:input.secret,model:input.route.modelId,instructions:input.instructions,input:input.messages.at(-1)?.content??nativeUser(input),toolsEnabled:input.tools.length>0,signal:input.signal,
   onThread:async()=>{},onTurn:async()=>{},
   onDelta:async text=>{driver.text+=text;await driver.input.onDelta?.(text);},
   onUsage:usage=>{driver.usage=usage;},
   onTool:(id,name,args)=>new Promise<string>((accept,rejectTool)=>{const call={id,name,arguments:JSON.stringify(args)};driver.call=call;driver.accept=accept;driver.rejectTool=rejectTool;pending.set(id,driver);settle(driver,[call]);})
  };
  Object.assign(turn,{native:input});if(!memory)turns.push(turn);
  const abort=()=>{driver.reject(input.signal.reason??new Error('aborted'));driver.rejectTool?.(input.signal.reason??new Error('aborted'));if(driver.call)pending.delete(driver.call.id);};
  input.signal.addEventListener('abort',abort,{once:true});
  Promise.resolve().then(()=>(memory?memoryReply:respond)(turn)).then(()=>settle(driver,[]),error=>driver.reject(error)).finally(()=>input.signal.removeEventListener('abort',abort));
 });
 return {run,turns,nativeTurns,reply:(fn:typeof respond)=>{respond=fn;},replyToMemory:(fn:typeof respond)=>{memoryReply=fn;}};
}
