import {it,expect,vi} from 'vitest';
const handlers=vi.hoisted(()=>new Map<string,Function>());
vi.mock('electron',async()=>({
 app:{getAppPath:()=>'/fixture'},net:{},powerMonitor:new (await import('node:events')).EventEmitter(),systemPreferences:{},
 ipcMain:{on:vi.fn(),removeListener:vi.fn(),handle:(key:string,fn:Function)=>handlers.set(key,fn),removeHandler:(key:string)=>handlers.delete(key)}
}));
vi.mock('../../src/main/meetings/pack',()=>({MeetingModels:class{state={status:'installed'};async init(){}}}));
import {MeetingController} from '../../src/main/meetings/controller';
import {registerMeetings} from '../../src/main/meetings/desktop';

it('only shares speech with a visible panel, without re-sending the whole transcript on each level update',async()=>{
 const show=vi.fn(),hide=vi.fn(),preview=vi.fn(()=>[{id:'first',startMs:0,speaker:'发言人 1',text:'最新的一句'}]);
 const meeting={id:'calendar',title:'示例',allDay:false,start:'2026-01-01T00:00:00Z',end:'2026-01-01T01:00:00Z',startDate:null,endDate:null};
 const state={pack:{status:'installed'},records:[{title:'历史'}],detail:{title:'手记'},revision:6,
  active:{id:'active',status:'recording',partial:'即时'.repeat(260)},autoMinutes:false};
 const controller={preview,state:()=>state,command:vi.fn(async()=>state),dispose:vi.fn(),activity:vi.fn()};
 const open=vi.spyOn(MeetingController,'open').mockResolvedValue(controller as any);
 const service={directory:'/fixture',meetingMinutes:vi.fn(),meetingSummaryTarget:vi.fn(),canRecord:vi.fn(()=>true)};
 const visible=vi.fn(()=>false);
 const menu={hide,visible:vi.fn(()=>false),previewVisible:visible,meetingState:vi.fn(),owns:(event:any)=>event.trusted};
 const mounted=await registerMeetings(service as any,()=>null,'file:///test',()=>menu as any,show);
 const send=(cmd:unknown,trusted=true)=>handlers.get('workday:meeting-command')!({trusted},cmd);
 try{
  expect((await send({type:'show',meeting},false)).ok).toBe(false);
  expect((await send({type:'show',meeting})).ok).toBe(false);
  expect((await send({type:'resume',id:'c0dad63c-a0b0-4511-afca-9e18abd31b24'})).ok).toBe(false);
  menu.visible.mockReturnValue(true);
  expect((await send({type:'show',meeting})).ok).toBe(true);
  expect(show).not.toHaveBeenCalled();
  expect(controller.command).toHaveBeenCalledWith({type:'start',meeting});
  const hidden=await send({type:'state'});
  expect(hidden.value).toMatchObject({active:{partial:''},autoMinutes:false,detail:null,records:[]});
  expect(hidden.value.preview).toBeUndefined();
  expect(preview).not.toHaveBeenCalled();
  expect((await send({type:'autoMinutes',enabled:true})).ok).toBe(false);
  visible.mockReturnValue(true);
  const popped=await send({type:'state'});
  expect(popped.value.preview).toEqual(preview());
  expect(popped.value.active.partial).toBe(state.active.partial);
  expect(JSON.stringify(popped)).not.toMatch(/手记|历史/);
  preview.mockClear();
  controller.activity(7,state.active);
  expect(preview).not.toHaveBeenCalled();
  expect(menu.meetingState).toHaveBeenLastCalledWith(expect.objectContaining({revision:7,preview:null}));
  visible.mockReturnValue(false);
  controller.activity(8,state.active);
  expect(menu.meetingState.mock.lastCall?.[0].preview).toBeUndefined();
  expect(menu.meetingState.mock.lastCall?.[0].active.partial).toBe('');
  visible.mockReturnValue(true);
  expect((await send({type:'speakerCount',id:'c0dad63c-a0b0-4511-afca-9e18abd31b24',count:3})).ok).toBe(true);
  state.active.status='finishing';
  expect((await send({type:'state'})).value.preview).toBeUndefined();
  service.canRecord.mockReturnValue(false);
  expect((await send({type:'show',meeting})).ok).toBe(false);
 }finally{await mounted.dispose();open.mockRestore()}
});
