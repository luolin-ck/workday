import {expect,it,vi} from 'vitest';
import type {AppState,Task} from '../../src/shared/types';
import {BUILTIN_HARNESS_IDS,type HarnessDefinition,type HarnessGraph} from '../../src/shared/cowork';
import {createRuntimeCall} from '../../src/renderer/shared/feedback';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MantineProvider} from '@mantine/core';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import {Projects} from '../../src/renderer/projects/projects';
import {KnowledgePage} from '../../src/renderer/knowledge/knowledge';
import {HarnessPage} from '../../src/renderer/harness/HarnessPage';
const state={projects:[{id:'a',name:'项目甲'},{id:'b',name:'已归档',archived:true}],conversations:[{id:'c',projectId:'a',title:'项目周报',updatedAt:'2026-11-01'},{id:'z',projectId:'b',title:'项目已收起',updatedAt:'2026-11-02'}],tasks:[{id:'t',title:'项目跟进',date:'2026-12-11',projectId:'a'},{id:'d',title:'项目删除',deletedAt:'old'}],knowledge:[],schedules:[],distillations:[]} as unknown as AppState;
it('displays direct project compose, recoverable archive and knowledge tree before personal documents',()=>{
 const html=renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value:{state} as Runtime},createElement(Projects,{selected:null,onSelect:vi.fn(),activeChat:null}),createElement(KnowledgePage))}));
 expect(html).toContain('查看归档');expect(html).toContain('在项目甲中新建聊天');
 const library=html.slice(html.indexOf('aria-label="知识库分类"'));
 const tabs=[...library.matchAll(/<button[^>]*role="tab"[^>]*>[\s\S]*?<\/button>/g)].map(match=>match[0]);
 expect(tabs.map(tab=>tab.replace(/<[^>]*>|\s/g,''))).toEqual(['知识树0','我的资料0']);
 expect(tabs[0]).toContain('aria-selected="true"');
});
it.each([null,'a','b'])('shows the workflow catalog without another project picker (project %s)',projectId=>{
 const html=renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value:{state} as Runtime},createElement(HarnessPage,{projectId}))}));
 const catalog=html.match(/<aside[^>]*aria-label="对话流程目录"[\s\S]*?<\/aside>/)?.[0]??'';
 expect(catalog).toContain('harness-catalog-items');
 expect(catalog).not.toMatch(/所属项目|不在项目中|project-picker|role="combobox"/);
});
const graph=(label:string):HarnessGraph=>({nodes:[{id:'author',type:'agent',label,instructions:'',model:null}]});
const published=[1,2].map(version=>({version,hash:String(version),publishedAt:'2026-12-01',graph:graph(version===1?'旧作者':'新作者')}));
function renderWorkflow(definition:Partial<HarnessDefinition>,projectId:string|null=null){
 const harness:HarnessDefinition={id:'custom',name:'自定义流程',description:'流程说明',version:2,createdAt:'',updatedAt:'',builtin:false,archived:false,versions:published,draft:null,...definition};
 const value={state:{...state,harnesses:[harness]}} as Runtime;
 return renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value},createElement(HarnessPage,{projectId}))}));
}
it.each([
 {name:'标准执行',id:BUILTIN_HARNESS_IDS.standard,builtin:true,draft:null},
 {name:'自定义流程',id:'custom',builtin:false,draft:graph('未发布作者')}
])('shows only the latest published graph and a static version for $name',definition=>{
 const html=renderWorkflow(definition);
 expect(html).toContain('新作者');
 expect(html).not.toMatch(/对话流程版本|role="combobox"|旧作者|未发布作者|已发布 v1|当前草稿/);
 expect(html).toContain('<small>已发布 v2</small>');
});
it('shows a draft only before a workflow is first published',()=>{
 const html=renderWorkflow({versions:[],draft:graph('未发布作者')});
 expect(html).toContain('未发布作者');
 expect(html).toContain('<small>当前草稿</small>');
 expect(html).not.toMatch(/对话流程版本|role="combobox"|已发布/);
});
it('keeps file versions static without exposing internal revision numbers',()=>{
 const html=renderWorkflow({source:'global'});
 expect(html).toContain('<small>当前文件版本</small>');
 expect(html).not.toMatch(/对话流程版本|role="combobox"|已发布|v[12]\b/);
});
it('waits for the active project catalog before showing workflows',()=>{
 const html=renderWorkflow({},'a');
 expect(html).toContain('正在读取');
 expect(html).not.toContain('自定义流程');
});
it('finds active projects, conversations and tasks while keeping archived or deleted records out',async()=>{
 const {quickResults}=await import('../../src/renderer/shared/quick-results');
 expect(quickResults(state,'项目').filter(x=>x.kind!=='页面').map(x=>x.id).sort()).toEqual(['a','c','t']);
});
it('merges concurrent task updates without overwriting or duplicating the newer row',async()=>{
 const {mergeTasks}=await import('../../src/renderer/shared/task-sync');
 const t={id:'a',version:3,title:'新值'} as Task;
 expect(mergeTasks([t],[{...t,version:1,title:'旧值'}])).toEqual([t]);
 expect(mergeTasks([t],[t])).toEqual([t]);
});
it('does not refresh state for reference reads or opening the API keys page',async()=>{
 const refresh=vi.fn().mockResolvedValue(null);
 const call=createRuntimeCall({call:async()=>({ok:true,value:[]})} as any,refresh,vi.fn());
 await call('context.conversations',{owner:{projectId:null,conversationId:null,draftKey:'fixture'},query:'a'});
 await call('skills.catalog',{projectId:null});
 await call('sources.openApiKeys',{});
 expect(refresh).not.toHaveBeenCalled();
});
