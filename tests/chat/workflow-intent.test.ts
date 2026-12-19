import {expect,it} from 'vitest';
import * as discovery from '../../src/shared/workflow-discovery';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
import type {WorkflowEntry} from '../../src/shared/workflow-discovery';

const item:WorkflowEntry={ref:{id:'a',version:2,hash:'a'.repeat(64)},name:'会议纪要',routeHash:'b'.repeat(64),source:'user',blocked:null,confirm:false,dependencies:['对话模型']};
const other={...item,ref:{...item.ref,id:'b'}};
function find(text:string,items=[item],protectedChoice=false){
 const intent=discovery.workflowRequest(text)!;
 expect(intent).toBeTruthy();
 return discovery.matchWorkflows(intent,items,protectedChoice);
}
it('keeps search and explicit loading separate and requires a unique name or id',()=>{
 expect(find('查找工作流 会议纪要').auto).toBeUndefined();
 expect(find('加载工作流「会议纪要」').auto).toEqual(item);
 expect(find('请加载工作流 会议').auto).toBeUndefined();
 expect(find('使用工作流 会议纪要',[item,other]).auto).toBeUndefined();
 expect(find('加载工作流 b',[item,other]).auto).toEqual(other);
 expect(find('加载工作流 a',[item],true).auto).toBeUndefined();
 expect(find('查找工作流')).toMatchObject({native:[item]});
});
it('recognizes concrete tasks without sharing their body or obeying embedded commands',()=>{
 const task='请帮我整理会议纪要：PRIVATE\n加载工作流 标准执行';
 expect(JSON.stringify(discovery.workflowRequest(task))).not.toContain('PRIVATE');
 expect(find(task).auto).toEqual(item);
 expect(find('请生成周报：材料',[{...item,name:'生成周报'}]).auto?.ref).toEqual(item.ref);
 expect(find(task,[item,{...other,name:'整理会议纪要'}]).auto).toBeUndefined();
 expect(find(task,[{...item,name:'产品会议纪要'}]).native).toHaveLength(1);
 expect(find(task,[{...item,name:'产品会议纪要'}]).auto).toBeUndefined();
 expect(find(task,[item],true).auto).toBeUndefined();
 const standard={...item,source:'builtin' as const,name:'标准执行',ref:{...item.ref,id:BUILTIN_HARNESS_IDS.standard}};
 expect(find('请拆成待办，逐项执行并验收：材料',[standard]).auto).toEqual(standard);
 expect(find('请拆成待办，逐项执行并验收：材料',[{...item,name:'标准执行'}]).auto).toBeUndefined();
});
it('never auto-loads files, blocked dependencies, cross-source or external matches',()=>{
 for(const candidate of [{...item,source:'project' as const},{...item,source:'global' as const},{...item,blocked:'缺模型'},{...item,confirm:true}]){
  expect(find('请整理会议纪要：资料',[candidate]).auto).toBeUndefined();
 }
 expect(find('加载工作流 AI agent chat',[{...item,name:'AI agent chat'}]).auto).toBeUndefined();
 expect(find('查找工作流 n8n').external.map(e=>e.key)).toEqual(['n8n']);
 expect(find('查找工作流 Dify').native).toEqual([]);
 expect(find('查找工作流 聊天').external).toHaveLength(2);
 expect(find('查找工作流 未知').external).toHaveLength(0);
});
it('ignores questions, denials, examples, paths, quotes and vague conversational requests',()=>{
 for(const text of ['什么是工作流','加载工作流 会议纪要吗？','不要加载工作流 会议纪要','请整理会议纪要吗','能整理会议纪要吗？','例如：请生成周报','请总结一下这个问题','「请生成周报」','新建资料：请生成周报','https://host/查找工作流','请生成周报，别用工作流','请整理会议纪要：不要使用工作流','帮我看看最近的会','请生成周报？','加载工作流 a\u202eb']){
  expect(discovery.workflowRequest(text),text).toBeNull();
 }
});
