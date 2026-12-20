import {expect,it,vi} from 'vitest';
import type {AppState,Task} from '../../src/shared/types';
import {createRuntimeCall} from '../../src/renderer/shared/feedback';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MantineProvider} from '@mantine/core';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import {Projects} from '../../src/renderer/projects/projects';
import {KnowledgePage} from '../../src/renderer/knowledge/knowledge';
const state={projects:[{id:'a',name:'项目甲'},{id:'b',name:'已归档',archived:true}],conversations:[{id:'c',projectId:'a',title:'项目周报',updatedAt:'2026-11-01'},{id:'z',projectId:'b',title:'项目已收起',updatedAt:'2026-11-02'}],tasks:[{id:'t',title:'项目跟进',date:'2026-12-11',projectId:'a'},{id:'d',title:'项目删除',deletedAt:'old'}],knowledge:[],schedules:[],distillations:[]} as unknown as AppState;
it('displays direct project compose, recoverable archive and knowledge tree before personal documents',()=>{
 const html=renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value:{state} as Runtime},createElement(Projects,{selected:null,onSelect:vi.fn(),activeChat:null}),createElement(KnowledgePage))}));
 expect(html).toContain('查看归档');expect(html).toContain('在项目甲中新建聊天');
 const library=html.slice(html.indexOf('aria-label="知识库分类"'));
 const tabs=[...library.matchAll(/<button[^>]*role="tab"[^>]*>[\s\S]*?<\/button>/g)].map(match=>match[0]);
 expect(tabs.map(tab=>tab.replace(/<[^>]*>|\s/g,''))).toEqual(['知识树0','我的资料0']);
 expect(tabs[0]).toContain('aria-selected="true"');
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
