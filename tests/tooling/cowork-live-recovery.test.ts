import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';
import {BUILTIN_HARNESS_IDS,type WorkSession} from '../../src/shared/cowork';
import {builtinHarnesses} from '../../src/main/cowork/harness-validator';

const {configureRecovery}=require('../../scripts/evaluation/cowork-live-recovery.cjs');
const {cases}=require('../../scripts/evaluation/cowork-tool-catalog-cases.json');
for(const sample of cases.filter((c:{group:string})=>c.group==='recovery')){
  it('drives synthetic recovery lifecycle '+sample.id,async()=>{
    const f=await fixture();
    await f.store.transaction(()=>f.store.put('settings',{id:'knowledge-memory',enabled:false}));
    const ctx={store:f.store,service:f.service,conversationId:f.chat.id,context:emptyContext(),model:f.model};
    const controller=await configureRecovery(sample,ctx);
    const actual=f.service['runChat'];
    let stalled=false;
    f.service['runChat']=async input=>{
      await controller.beforeModel(input);
      if(!stalled&&['recovery-02','recovery-03'].includes(sample.id)&&input.tools.some(t=>t.name!=='workday_skill_read')){
        stalled=true;
        return new Promise((_,reject)=>input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true}));
      }
      const result=await actual(input);
      await controller.afterModel(result);
      return result;
    };
    f.response(async turn=>{
      const input=f.host.nativeTurns.at(-1)!;
      if(sample.id==='recovery-01'){
        const mcp=input.tools.find(t=>t.name.startsWith('wd_'))!;
        await turn.onTool(randomUUID(),mcp.name,{});return;
      }
      if(sample.id==='recovery-04'&&input.instructions.includes('你是独立只读评审')){
        const user=input.nativeHistory.filter(x=>x.role==='user').at(-1)!;
        const content=typeof user.content==='string'?user.content:(user.content as {text:string}[]).map(p=>p.text).join('');
        await turn.onDelta(JSON.stringify({candidateHash:JSON.parse(content).candidate.hash,verdict:'pass',findings:[]}));return;
      }
      await turn.onDelta(sample.id==='recovery-04'?sample.setup.candidate.text:sample.id==='recovery-03'?'A':'纸模盘点');
    });
    try{
      const sent=await controller.dispatch(()=>f.service.call('chat.send',{
        conversationId:f.chat.id,text:sample.prompt,model:f.model,context:ctx.context
      }));
      const request=ctx.store.get<any>('requests',sent.requestId);
      expect(request.status).toBe(controller.expectedRequestStatus);
      if(sample.id==='recovery-04'){
        const builtIn=builtinHarnesses().find(h=>h.id===BUILTIN_HARNESS_IDS.adversarial)!;
        const original=builtIn.versions.find(v=>v.version===1)!;
        const {harness}=ctx.store.get<WorkSession>('workSessions',request.workId)!;
        expect(harness.graph).toEqual(original.graph);
        expect(harness.ref.id).not.toBe(builtIn.id);
        expect(harness.ref.hash).toBe(original.hash);
      }
      const reply=ctx.store.get<any>('messages',request.assistantMessageId);
      const checks=await controller.grade({request,reply,store:ctx.store});
      expect(Object.keys(checks).length).toBeGreaterThan(3);
      expect(Object.entries(checks).filter(([,ok])=>ok!==true)).toEqual([]);
    }finally{await controller.cleanup?.();}
  });
}
