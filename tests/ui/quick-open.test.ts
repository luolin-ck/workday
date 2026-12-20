import {expect,it} from 'vitest';
import type {AppState} from '../../src/shared/types';
import {quickResults} from '../../src/renderer/shared/quick-results';
import {pageLinks} from '../../src/renderer/shared/navigation';

const state = {
  projects:[{id:'p',name:'上海研发'}, {id:'closed',name:'归档项目',archived:true}],
  tasks:[
    {id:'a',projectId:'p',title:'核对周报',date:'2026-12-11',completed:true,completedDate:'2026-12-12'},
    {id:'b',projectId:'closed',title:'已归档事项'},
    {id:'c',projectId:null,title:'已删除事项',deletedAt:'deleted'}
  ],
  conversations:[
    {id:'d',projectId:'p',title:'设计复盘 Q4',updatedAt:'2026-12-10'},
    {id:'e',projectId:'p',title:'归档对话',archived:true}
  ],
  schedules:[
    {id:'s',projectId:'p',name:'自动周报',spec:{time:'08:30'},prompt:'私人提示词',updatedAt:'2026-12-10'},
    {id:'s2',projectId:'closed',name:'归档计划',spec:{time:'08:30'}}
  ],
  comfyWorkflows:[
    {name:'图片处理',ref:{hash:'abcdef123456'}},
    {name:'图片处理',ref:{hash:'0123456789ab'}}
  ]
} as unknown as AppState;
const ids = (query:string)=>quickResults(state,query).map(row=>row.id);

it('finds terms in any order across titles, scope and date, including full-width text',()=>{
  expect(ids('  复盘　上海  ｑ４ ')).toEqual(['d']);
  expect(ids('12-12 周报 完成')).toEqual(['a']);
  expect(ids('12-11 周报')).toEqual([]);
  expect(ids('已删除')).toEqual([]);
  expect(ids('归档')).toEqual([]);
});
it('resolves real schedules without indexing retired workflows, without indexing private prompt contents',()=>{
  expect(ids('８：３０ 上海 周报')).toEqual(['s']);
  expect(ids('私人提示词')).toEqual([]);
  expect(ids('图片处理')).toEqual([]);
  expect(ids('工作流 abcdef12')).toEqual([]);
  expect(ids('ComfyUI 图片').length).toBe(0);
});
it('offers built-in destinations even with an empty account and supports common search aliases',()=>{
  const empty={projects:[],tasks:[],conversations:[],schedules:[]} as unknown as AppState;
  expect(quickResults(empty,'').map(item=>item.id)).toEqual(expect.arrayContaining(['Home','项目','定时任务','工作流','插件','知识库','设置']));
  expect(ids('知识树')[0]).toBe('知识库');
  expect(ids('日历')[0]).toBe('Home');
  expect(ids('计划')[0]).toBe('定时任务');
  expect(ids('缺失关键词')).toEqual([]);
});
it('keeps the workflow destination available for its title and aliases',()=>{
  expect.soft(pageLinks.工作流.icon).toBe('workflow');
  for(const query of ['ｃｏｍｆｙｕｉ','画布','生图工作流'])expect(ids(query)).toEqual([]);
  for(const query of ['工作流','对话流程']){
    expect.soft(quickResults(state,query)[0],query).toMatchObject({kind:'页面',id:'工作流',title:'工作流'});
  }
});
it('keeps matches beyond the first 60 available and prioritizes exact titles before recency',()=>{
  const conversations=Array.from({length:124},(_,i)=>({id:'item-'+i,projectId:null,title:i===0?'报告':'报告 '+i,updatedAt:String(i).padStart(4,'0')}));
  const rows=quickResults({...state,conversations} as AppState,'报告');
  expect(rows).toHaveLength(124);
  expect(rows[0].id).toEqual('item-0');
  expect(rows[1].id).toEqual('item-123');
  expect(rows.at(-1)?.id).toEqual('item-1');
});
