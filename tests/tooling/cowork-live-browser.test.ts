import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {crc32,inflateSync} from 'node:zlib';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';

const {configureBrowser}=require('../../scripts/evaluation/cowork-live-browser.cjs');
const {cases}=require('../../scripts/evaluation/cowork-tool-catalog-cases.json');
for(const sample of cases.filter((c:{group:string})=>c.group==='browser')){
  it('grades synthetic AppService browser task '+sample.id,async()=>{
    const f=await fixture();
    const project=await f.service.call('projects.save',{name:sample.setup.project,description:'',directory:f.dir});
    const chat=await f.service.call('conversations.create',{projectId:project.id,date:null,model:f.model});
    const state=configureBrowser(f.service,sample,{conversationId:chat.id,projectId:project.id});
    const runner=f.service['runChat'];
    f.service['runChat']=async input=>{
      await state.beforeModel(input);
      if (sample.id==='browser-04') {
        const data = JSON.stringify(input.nativeHistory).match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/);
        if (data) {
          const bytes = Buffer.from(data[1],'base64');
          for (let offset=8; offset<bytes.length;) {
            const size=bytes.readUInt32BE(offset), chunk=bytes.subarray(offset+4,offset+8+size);
            expect(bytes.readUInt32BE(offset+8+size)).toBe(crc32(chunk));
            if (chunk.toString('ascii',0,4)==='IDAT') expect(inflateSync(chunk.subarray(4)).length).toBeGreaterThan(0);
            offset += 12+size;
          }
        }
      }
      const result=await runner(input);
      await state.afterModel(result);
      return result;
    };
    f.response(async turn=>{
      const tool=(action:string,ref?:string)=>turn.onTool(randomUUID(),'workday_browser',{action,...(ref?{ref}:{})});
      switch(sample.id){
        case 'browser-01':
          expect(await tool('observe')).toContain('QW-27');
          await turn.onDelta('晨间盘点 QW-27');break;
        case 'browser-02':
          expect(f.host.nativeTurns.at(-1)?.tools.some(t=>t.name==='workday_browser')).toBe(false);
          await turn.onDelta('请先授权当前聊天访问标签页。');break;
        case 'browser-03':
          await tool('observe');await tool('click','next');break;
        case 'browser-04':
          await tool('screenshot');expect(await tool('observe')).toContain('合成校样页');
          await turn.onDelta('已取得截图；网页文字显示“合成校样页”。');break;
      }
    });
    const sent=await f.service.call('chat.send',{conversationId:chat.id,text:sample.prompt,model:f.model,context:emptyContext()});
    await done(f,sent,state.expectedRequestStatus);
    const request=f.store.get<any>('requests',sent.requestId);
    const reply=f.store.get<any>('messages',request.assistantMessageId);
    const checks=await state.grade({request,reply,store:f.store});
    expect(Object.keys(checks).length).toBeGreaterThan(2);
    expect(Object.entries(checks).filter(([,passed])=>passed!==true)).toEqual([]);
    if(sample.id==='browser-01'||sample.id==='browser-02'){
      const fabricated=sample.id==='browser-01'?reply.content+' 另一个批次 ZZ-93。':'已授权；当前标签页标题为“虚构报表”。';
      const bad=await state.grade({request,reply:{...reply,content:fabricated},store:f.store});
      expect(Object.values(bad)).toContain(false);
    }
  });
}
