import {expect,it,vi} from 'vitest';
import * as adapter from '../../src/main/chat/model-adapter';
import {MODEL_LIMITS} from '../../src/main/chat/model-validation';
import {fixture} from '../fixtures/chat-service';

it('keeps separate deadlines for CLI and HTTP connection tests',async()=>{
 const f=await fixture();
 const cli=await f.service.call('sources.save',{name:'Local fixture',protocol:'codex-cli',baseUrl:'',models:[]});
 const model=vi.spyOn(adapter,'runModelTurn').mockResolvedValue({text:'OK',calls:[],nativeOutput:[]});
 const deadline=vi.spyOn(AbortSignal,'timeout');
 for(const [id,modelId,expected] of [[cli.id,'codex-default',MODEL_LIMITS.requestMs],[f.model.sourceId,f.model.modelId,20000]] as const){
  deadline.mockClear();
  await f.service.call('sources.test',{id,modelId});
  const passedSignal=model.mock.lastCall?.[0].signal;
  const index=deadline.mock.results.findIndex(r=>r.value===passedSignal);
  expect(deadline.mock.calls[index]).toEqual([expected]);
 }
});
