import {expect,it,vi} from 'vitest';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
it('allows a fresh attended window step in current standard execution without exposing it to planning',async()=>{
 const f=await fixture();
 const host={active:()=>true,revoke:vi.fn(),release:vi.fn(),execute:vi.fn(async()=>({result:{controls:[]}}))};
 f.service.desktopHost=host;
 const def=await f.service.call('harness.get',{projectId:null,id:BUILTIN_HARNESS_IDS.standard});
 const v=def.versions.at(-1)!;
 const harness={id:def.id,hash:v.hash,version:v.version};
 let planned=false,offered=false;
 f.response(async t=>{
  const has=f.host.nativeTurns.at(-1)!.tools.some(t=>t.name==='workday_desktop');
  if(t.instructions.includes('你是流程规划节点')){
   planned=true;expect(has).toBe(false);return t.onDelta('{"steps":["查看窗口"]}');
  }
  if(has&&!offered){offered=true;await t.onTool('view','workday_desktop',{action:'observe'});}
  await t.onDelta('观察结束');
 });
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text:'在我选定的应用窗口查看报告日期',model:f.model,harness,context:emptyContext()}));
 expect(offered).toBe(true);expect(host.execute).toHaveBeenCalledTimes(1);
 expect(f.host.nativeTurns.at(-1)?.tools.map(t=>t.name)).toEqual(['workday_desktop']);
});
