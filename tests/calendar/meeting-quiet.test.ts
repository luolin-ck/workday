import {it,expect} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MeetingDatabase} from '../../src/main/meetings/database';
import {meetingCommand} from '../../src/main/meetings/commands';
import {WorkDayProvider} from '../../src/renderer/shared/component-theme';
import {MeetingPackage} from '../../src/renderer/meetings/MeetingPackage';
import {RecordingContext,initialState} from '../../src/renderer/meetings/recording';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';

it('defaults to automatic minutes for new recordings and keeps a local opt-out across restarts',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'workday-summary-'));
 let db=await MeetingDatabase.open(dir);
 try{
  expect(db.autoMinutes).toBe(true);
  db.autoMinutes=false;
  db.close();
  db=await MeetingDatabase.open(dir);
  expect(db.autoMinutes).toBe(false);
  db.autoMinutes=true;
  expect(db.autoMinutes).toBe(true);
 }finally{db.close();await rm(dir,{recursive:true,force:true});}
});
it('limits the switch to an explicit boolean with no destination or meeting payload',()=>{
 const item={type:'autoMinutes',enabled:false};
 expect(meetingCommand.safeParse(item).success).toBe(true);
 expect(meetingCommand.safeParse({...item,model:'alternative'}).success).toBe(false);
 expect(meetingCommand.safeParse({...item,enabled:1}).success).toBe(false);
});
it.each(['installed','failed'] as const)('keeps the automatic minutes opt-out accessible with the package %s',status=>{
 const active=status==='failed'?{id:'active',meetingId:'scheduled',title:'测试',status:'interrupted' as const,
  startedAt:'2026-12-30T08:00:00Z',endedAt:null,durationMs:15000,version:1,device:'',level:0,partial:''}:null;
 const state={...initialState,active,pack:{...initialState.pack,status},autoMinutes:!!active};
 const value={state,command:async()=>{},request:()=>{},settings:()=>{},history:()=>{},back:null,focus:null,focused:()=>{}};
 const ui=renderToStaticMarkup(createElement(WorkDayProvider,{appearance:'mono',children:
  createElement(RuntimeContext.Provider,{value:{} as Runtime},
    createElement(RecordingContext.Provider,{value},createElement(MeetingPackage,{focused:false})))}));
 expect(ui).toContain('会后自动整理纪要');
 expect(ui).toMatch(/转写文字.*默认.*模型/);
 const control=ui.match(/<input[^>]*id="auto-minutes"[^>]*>/)?.[0];
 expect(control).toBeDefined();
 expect(control).not.toContain('disabled');
 expect(control?.includes('checked=""')).toBe(!!active);
});
