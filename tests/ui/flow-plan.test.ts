import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WorkPlan, replyStatus } from '../../src/renderer/chat/TurnActivity';
import { HarnessGraph } from '../../src/renderer/harness/HarnessGraph';
import { HarnessPage } from '../../src/renderer/harness/HarnessPage';
import { currentSelection, harnessOptions } from '../../src/renderer/harness/HarnessPicker';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import { BUILTIN_HARNESS_IDS, type HarnessDefinition, type HarnessGraph as Graph, type WorkSession } from '../../src/shared/cowork';
import type { Message } from '../../src/shared/types';

const graph: Graph = { nodes: [
  { id: 'plan', type: 'plan', label: '流程规划' },
  { id: 'agent', type: 'agent', label: '作者', instructions: '', model: null },
  { id: 'verify', type: 'verify', label: '交付验收' }
] };
const standardGraph: Graph = { nodes: [
  { id: 'decision', type: 'decision', label: '任务判断' },
  graph.nodes[0],
  { id: 'author', type: 'agent', label: '作者', instructions: '', model: null },
  graph.nodes[2]
] };
const standardRef = { id: BUILTIN_HARNESS_IDS.standard, version: 3, hash: 'c'.repeat(64) };
const work: WorkSession = {
  id: 'work', conversationId: 'chat', requestId: 'request', userMessageId: 'user', assistantMessageId: 'assistant',
  goal: '整理周报', revision: 1, epoch: 1, status: 'running', createdAt: '', updatedAt: '',
  harness: { ref: { id: BUILTIN_HARNESS_IDS.standard, version: 2, hash: 'b'.repeat(64) }, name: '标准执行', graph },
  model: { sourceId: 'fixture', modelId: 'fixture' }, sourceVersion: 1, projectId: null,
  deliverable: { format: 'answer', required: false }, usage: { modelCalls: 1, toolCalls: 0 }, events: [], inbox: [], artifacts: [],
  currentNodeId: 'agent', plan: [
    { id: '1', title: '读取本周事项', status: 'completed' },
    { id: '2', title: '对比进度', status: 'running' },
    { id: '3', title: '整理周报', status: 'pending' }
  ]
};
const oldRef = { ...standardRef, version: 1, hash: 'a'.repeat(64) };
const standard: HarnessDefinition = {
  id: standardRef.id, version: standardRef.version, name: '标准执行', description: '', builtin: true, archived: false,
  createdAt: '', updatedAt: '', draft: null, versions: [
    { ...oldRef, graph: { nodes: graph.nodes.slice(1) }, publishedAt: '' },
    { ...work.harness.ref, graph, publishedAt: '' },
    { ...standardRef, graph: standardGraph, publishedAt: '' }
  ]
};
const reply: Message = { id: 'assistant', conversationId: 'chat', requestId: 'request', role: 'assistant', status: 'running', content: '', createdAt: '' };
const render = (overrides: Partial<WorkSession> = {}) => renderToStaticMarkup(createElement(WorkPlan, { work: { ...work, ...overrides } }));

const graphIcons = (html: string) => [...html.matchAll(/lucide-([\w-]+)/g)].map(match => match[1]);

it('groups optional planning under the decision and explains when the agent acts directly', () => {
  const state: Partial<Runtime['state']> = { projects: [], harnesses: [standard] };
  const value = { state } as Runtime;
  const html = renderToStaticMarkup(createElement(RuntimeContext.Provider, { value }, createElement(HarnessPage, { projectId: null })));
  expect(html).toMatch(/任务判断.*简单任务.*直接执行.*<ol[^>]*aria-label="按需规划".*流程规划.*复杂任务.*拆解.*<\/ol>.*作者.*交付验收/);
  expect(html.match(/data-node-id="plan"/g)).toHaveLength(1);
  const details = html.slice(html.indexOf('aria-label="节点详情"'));
  expect(details).toMatch(/任务判断.*直接执行.*定时任务.*规划/);
  expect(details).not.toContain('角色模型');
});

it('keeps planning progress out of direct replies and shows it only on the planning path', () => {
  const direct = { ...work, harness: { ...work.harness, ref: standardRef, graph: standardGraph }, currentNodeId: 'author', plan: undefined };
  expect(render(direct)).toBe('');
  expect(replyStatus(reply, { ...direct, currentNodeId: 'decision' })?.label).toBe('正在等待回复');
  expect(replyStatus(reply, direct)?.label).toBe('正在等待回复');
  expect(replyStatus({ ...reply, content: '你好' }, direct)?.label).toBe('正在回复');
  expect(replyStatus(reply, { ...direct, currentNodeId: 'plan' })?.label).toBe('正在规划步骤');
});

it('shows a distinct planning node and the planning phase before a list exists', () => {
  const html = renderToStaticMarkup(createElement(HarnessGraph, { graph, currentNodeId: 'plan' }));
  expect(html).toContain('aria-label="规划 节点 流程规划"');
  expect(html).toContain('lucide-list-checks');
  expect(html.indexOf('流程规划')).toBeLessThan(html.indexOf('作者'));
  expect(render({ plan: undefined })).toBe('');
  expect(replyStatus(reply, { ...work, currentNodeId: 'plan', plan: undefined })?.label).toBe('正在规划步骤');
  expect(replyStatus(reply, work)?.label).toBe('正在执行第 2 步');
});

it('keeps ordinary chat separate from standard execution and offers only the latest publication even with an older selection', () => {
  expect(harnessOptions([standard]).map(item => item.label)).toEqual(['标准执行 · v3']);
  expect(currentSelection([standard],null)).toBeNull();
  for (const ref of [oldRef, work.harness.ref, standardRef]) expect(currentSelection([standard],ref)).toEqual(standardRef);
  const unknown = {...oldRef,hash:'0'.repeat(64)};
  expect(currentSelection([standard],unknown,unknown)).toEqual(unknown);
  expect(standard.versions[0].version).toBe(1);
  expect(harnessOptions([{ ...standard, id: 'custom', builtin: false }])).toHaveLength(1);
});

it('offers the latest review only, hiding all older bindings and retired iteration', () => {
  const review: HarnessDefinition = {
    id: BUILTIN_HARNESS_IDS.adversarial, version: 3, name: '对抗评审', createdAt: '', updatedAt: '', description: '', builtin: true, archived: false, draft: null,
    versions: [1, 2, 3].map(version => ({ version, hash: String(version).repeat(64), graph, publishedAt: '' }))
  };
  const retired = { ...review, id: BUILTIN_HARNESS_IDS.iteration, name: '迭代改进' };
  const old = { id: review.id, version: 1, hash: review.versions[0].hash };
  const labels = () => harnessOptions([retired, review]).map(item => item.label);
  expect(labels()).toEqual(['对抗评审 · v3']);
  expect(currentSelection([review], old)?.version).toBe(3);
  expect(currentSelection([{...review,source:'project'}], old)).toEqual(old);
});

it('shows evidence feedback and both completion checks only on the pinned evidence review loop', () => {
  const renderReview = (evidence: boolean) => renderToStaticMarkup(createElement(HarnessGraph, {
    graph: { nodes: [graph.nodes[0], {
      id: 'challenge', type: 'loop', mode: 'at_most', iterations: 2, label: '对抗评审', body: [
        { id: 'author', type: 'agent', label: '作者', instructions: '', model: null },
        { id: 'challenger', type: 'review', label: '独立评审', instructions: '', model: null, ...(evidence ? { rubric: 'evidence' as const } : {}) }
      ]
    }, graph.nodes[2]] }, currentNodeId: 'challenger', iteration: 2
  }));
  const html = renderReview(true);
  expect(html).toMatch(/流程规划.*最多 2 轮.*作者.*独立评审.*第 2 轮.*附上证据，退回作者修改.*交付验收/);
  expect(html).toContain('评审和交付检查均通过');
  expect(html.match(/<button /g)).toHaveLength(5);
  const ordinary = renderReview(false);
  expect(ordinary).not.toMatch(/附上证据|评审和交付检查均通过/);
  expect(graphIcons(ordinary)).toEqual(['square-pen', 'list-checks', 'refresh-cw', 'sparkle', 'search', 'circle-check']);
});

it('opens the list in progress, tracks just the current step and collapses only after completion', () => {
  const html = render();
  expect(html).toMatch(/<details[^>]* open=/);
  expect(html).toContain('已完成 1/3');
  expect(html).toMatch(/<ol.*读取本周事项.*已完成.*aria-current="step".*对比进度.*进行中.*整理周报.*待处理/);
  expect(html.match(/aria-current="step"/g)).toHaveLength(1);
  const plan = work.plan!.map(step => ({ ...step, status: 'completed' as const }));
  expect(render({ plan })).toMatch(/<details[^>]* open=/);
  const done = render({ plan, status: 'completed' });
  expect(done).toContain('已完成 3/3');
  expect(done).not.toMatch(/ open=|aria-current|进行中/);
  expect(done).toContain('整理周报');
});

it.each([
  ['paused', '已暂停'], ['waiting_user', '等待补充'], ['failed', '执行失败'], ['stopped', '已停止'],
  ['interrupted', '已中断'], ['budget_exhausted', '未完成'], ['completed', '未完成']
] as const)('keeps unfinished %s steps visible and never claims they are running or complete', (status, label) => {
  const html = render({ status });
  expect(html).toMatch(/<details[^>]* open=/);
  expect(html).toContain('已完成 1/3');
  expect(html).toContain(label);
  expect(html).not.toMatch(/进行中|activity-pulse|aria-current/);
});

it('shows both rounds and identifies model A as the only synthesizer',()=>{
 const html=renderToStaticMarkup(createElement(HarnessGraph,{graph:{nodes:[
  {id:'debate',type:'debate',label:'双模型对抗',iterations:2},
  {id:'synthesis',type:'agent',label:'汇总交付',instructions:'',model:null},
  graph.nodes[2]
 ]},currentNodeId:'debate',iteration:2}));
 expect(html).toMatch(/双模型对抗.*并行.*互评.*第 2 轮.*汇总交付.*模型 A.*交付验收/);
 expect(graphIcons(html)).toEqual(['square-pen','message-round','sparkle','circle-check']);
 expect(html.match(/<button /g)).toHaveLength(3);
 expect(html).not.toMatch(/退回作者|通过即结束/);
});
