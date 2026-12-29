import {expect,it} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {fixture} from '../fixtures/chat-service';
import {settledRequest} from '../fixtures/request-completion';

it('gives a foreign author the current input and candidate without the selected source’s earlier chat',async()=>{
 const f=await fixture();
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const send=async(text:string,harness?:{id:string;version:number;hash:string})=>{
  const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text,model:f.model,context:emptyContext(),harness});
  const request=await settledRequest(f.service,sent.requestId);
  expect(request.status,request.error).toBe('complete');
 };
 await send('PREVIOUS_SOURCE_ONLY');
 const other=await f.service.call('sources.save',{name:'Independent author',protocol:'codex-cli',baseUrl:'',models:[]});
 const [standard]=await f.service.call('harness.list',{});
 const graph=structuredClone(standard.versions[0].graph);
 graph.nodes=graph.nodes.filter(n=>n.type!=='decision'&&n.type!=='plan');
 graph.nodes.splice(1,0,{id:'second-author',type:'agent',label:'Second author',instructions:'Use the author handoff',model:{sourceId:other.id,modelId:'codex-default'}});
 let harness=await f.service.call('harness.saveDraft',{name:'Two authors',description:'Fixture',graph});
 await f.service.call('harness.validate',{id:harness.id});
 await f.service.call('harness.tryRun',{id:harness.id});
 harness=await f.service.call('harness.publish',{id:harness.id,expectedVersion:harness.version});
 f.response(turn=>turn.onDelta(turn.sourceId===other.id?'FINAL_SYNTHETIC_ANSWER':'AUTHORIZED_CANDIDATE'));
 const start=f.host.nativeTurns.length;
 await send('CURRENT_EXPLICIT_INPUT',{id:harness.id,version:1,hash:harness.versions[0].hash});
 const turns=f.host.nativeTurns.slice(start);
 const inputs=(sourceId:string)=>turns.filter(t=>t.route.sourceId===sourceId).map(t=>JSON.stringify(t.nativeHistory));
 expect(inputs(f.model.sourceId).some(body=>body.includes('PREVIOUS_SOURCE_ONLY'))).toBe(true);
 const foreign=inputs(other.id);
 expect(foreign.length).toBeGreaterThan(0);
 for(const body of foreign){
  expect(body).toContain('CURRENT_EXPLICIT_INPUT');
  expect(body).toContain('AUTHORIZED_CANDIDATE');
  expect(body).not.toContain('PREVIOUS_SOURCE_ONLY');
 }
});
