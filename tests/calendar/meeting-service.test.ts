import {expect,it} from 'vitest';
import {fixture} from '../fixtures/chat-service';
import type {MeetingRecord} from '../../src/shared/meeting-records';
import type {Source} from '../../src/shared/types';

it('selects only the enabled default API chat model for automatic meeting minutes',async()=>{
  const {service,store,model}=await fixture();
  await service.call('settings.defaultModel',{model:null});
  expect(service.meetingSummaryTarget()).toBeUndefined();
  await service.call('settings.defaultModel',{model});
  const source=store.get<Source>('sources',model.sourceId)!;
  expect(service.meetingSummaryTarget()).toEqual({model,configVersion:source.configVersion});
  for(const change of [{enabled:false},{protocol:'codex-cli' as const},{chatModelIds:[]},
    {models:source.models.map(m=>({...m,supportsChat:false}))}]){
    await store.transaction(()=>store.put('sources',{...source,...change}));
    expect(service.meetingSummaryTarget()).toBeUndefined();
  }
  await store.transaction(()=>store.put('sources',source));
  expect(service.reserveUpdate()).toBe(true);
  expect(service.meetingSummaryTarget()).toBeUndefined();
  service.cancelUpdate();
});

it('reserves updates and restore only outside a recording',async()=>{
  const {service}=await fixture();
  service.meetingBusy=()=>true;
  expect(service.reserveUpdate()).toBe(false);
  await expect(service.call('data.restoreCopy',{token:crypto.randomUUID()})).rejects.toThrow(/会议/);
  service.meetingBusy=()=>false;
  expect(service.reserveUpdate()).toBe(true);
  expect(service.canRecord()).toBe(false);
  service.cancelUpdate();
  expect(service.canRecord()).toBe(true);
});

it('sends only consented text to the current API model, outside the chat and memory stores',async()=>{
  const f=await fixture(async request=>{
    expect(request.tools).toEqual([]);
    expect(request.nativeHistory).toEqual([]);
    expect(JSON.stringify(request.messages)).not.toContain('私密');
    return {text:'{"summary":{"text":"下周回顾","ids":[1]},"topics":[]}',calls:[],nativeOutput:[]};
  });
  const record:MeetingRecord={id:'私密',title:'私密',meetingId:null,version:1,startedAt:'',endedAt:'2026',durationMs:20,
    turns:[{kind:'speech',id:'私密',speaker:'私密',startMs:0,endMs:20,text:'下周回顾'}],names:{},minutes:[],minutesStale:false};
  await f.service.call('settings.defaultModel',{model:f.model});
  const {configVersion}=(await f.service.call('state.get',{})).sources[0];
  const signal=new AbortController().signal;
  await expect(f.service.meetingMinutes(record,f.model,configVersion+1,signal)).rejects.toThrow(/配置/);
  expect((await f.service.meetingMinutes(record,f.model,configVersion,signal))[0].text).toBe('下周回顾');
  await f.service.call('settings.defaultModel',{model:null});
  await expect(f.service.meetingMinutes(record,f.model,configVersion,signal)).rejects.toThrow();
  expect(f.store.list('messages')).toHaveLength(0);
  expect(f.store.list('requests')).toHaveLength(0);
});
