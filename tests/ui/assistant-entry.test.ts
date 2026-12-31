import {MantineProvider} from '@mantine/core';
import {createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import {Schedules} from '../../src/renderer/calendar/schedules';
import {emptyContext} from '../../src/shared/types';

const render=(selected?:string,previewed=false)=>{
 const state={schedules:[{id:'a',projectId:'p',model:{sourceId:'s',modelId:'plain'},name:'产品进展',assistant:{ai:false},
  ...(previewed?{previewedAt:'2026-12-31T00:00:00Z'}:{}),status:'paused',spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'},
  context:emptyContext()}],projects:[{id:'p',name:'测试项目'}],sources:[],runs:[],harnesses:[]};
 return renderToStaticMarkup(h(MantineProvider,null,h(RuntimeContext.Provider,{value:{state} as unknown as Runtime},h<{initialScheduleId?:string}>(Schedules,{initialScheduleId:selected}))));
};
it('exposes a separate project assistant entry without replacing ordinary schedules',()=>{
 const list=render();expect(list).toContain('新建项目助理');expect(list).toContain('创建计划');expect(list).toContain('试运行');
});
it('shows read scope and offers trial first, only then presents normal run',()=>{
 const detail=render('a');expect(detail).toContain('项目待办');expect(detail).toContain('试运行');
 expect(render('a',true)).toContain('立即运行');
});

it('keeps only the latest manual brief per project role and day in the home agenda',async()=>{
 const {scheduleMonth}=await import('../../src/renderer/calendar/agenda');
 const date='2026-12-31',at=(h:number)=>date+'T'+h+':00:00Z';
 const plan={id:'a',name:'产品进展',assistant:{ai:false},spec:{timezone:'UTC'},createdAt:at(10)} as import('../../src/shared/types').Schedule;
 const rows=[11,12].map(h=>({id:String(h),scheduleId:'a',triggerType:'manual',status:'success',startedAt:at(h),delivery:{revision:1}} as import('../../src/shared/types').ScheduleRun));
 const result=scheduleMonth([plan],rows,date,date,'UTC',Date.parse(at(14)));
 expect(result.days.get(date)?.map(s=>s.at)).toEqual([new Date(at(12)).toISOString()]);
 expect([...result.results.values()].map(x=>x.id)).toEqual(['12']);
});
