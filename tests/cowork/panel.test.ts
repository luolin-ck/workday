import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { WorkSession, WorkStatus } from '../../src/shared/cowork';
import { groupReplyWork } from '../../src/renderer/chat/cowork';
import { UnboundWorkFiles } from '../../src/renderer/chat/MessageArtifacts';
import type { Message } from '../../src/shared/types';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

const work: WorkSession = {
  id: 'work', conversationId: 'chat', requestId: 'request', userMessageId: 'user', assistantMessageId: 'assistant',
  goal: '合成问候', revision: 1, epoch: 1, status: 'completed', createdAt: '2026-11-12T00:00:00Z', updatedAt: '2026-11-12T00:00:00Z',
  harness: { ref: { id: 'standard', version: 1, hash: 'a'.repeat(64) }, name: '标准执行', graph: { nodes: [{ id: 'verify', type: 'verify', label: '交付验收' }], budget: { maxModelCalls: 32, maxToolCalls: 64, maxDurationMs: 600000, maxAgentRounds: 12 } } },
  model: { sourceId: 'fixture', modelId: 'fixture' }, sourceVersion: 1, projectId: null,
  deliverable: { format: 'answer', required: false }, usage: { modelCalls: 1, toolCalls: 0 }, events: [], inbox: [], artifacts: [],
};
function render(works: WorkSession[]) {
  const call = vi.fn(), runtime = { call, report: vi.fn() } as unknown as Runtime;
  const {unboundArtifacts}=groupReplyWork([],works);
  const html = renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children: createElement(RuntimeContext.Provider, { value: runtime }, createElement(UnboundWorkFiles, { artifacts:unboundArtifacts })) }));
  expect(call).not.toHaveBeenCalled();
  return html;
}

const statuses: WorkStatus[] = ['running', 'paused', 'waiting_user', 'interrupted', 'failed', 'budget_exhausted', 'stopped', 'completed'];
const artifactWork: WorkSession = { ...work, id: 'artifact-work', artifacts: [{ id: 'artifact', workId: 'artifact-work', name: '合成报告.html', revision: 1, mime: 'text/html', relativePath: 'report.html', bytes: 100, sha256: 'b'.repeat(64), createdAt: work.createdAt, validation: { status: 'valid', checks: [], errors: [] } }] };

it('binds exact stored replies even when a request is ambiguous and only assigns a unique live placeholder', () => {
  const assistant:Message={id:work.assistantMessageId,requestId:work.requestId,conversationId:work.conversationId,role:'assistant',content:'',status:'complete',createdAt:work.createdAt};
  const live={...assistant,id:'stream-'+work.requestId};
  const duplicate=groupReplyWork([assistant,live],[artifactWork]);
  expect(duplicate.artifactsForReply.get(assistant.id)).toEqual(artifactWork.artifacts);
  expect(duplicate.unboundArtifacts).toHaveLength(0);
  expect(groupReplyWork([live],[artifactWork]).artifactsForReply.get(live.id)).toEqual(artifactWork.artifacts);
  expect(groupReplyWork([{...assistant,id:'other'},live],[artifactWork]).unboundArtifacts).toEqual(artifactWork.artifacts);
});

it.each(statuses)('renders no execution panel for %s answer-only work without changing stored records', status => {
  const works = [{ ...structuredClone(work), status }, { ...structuredClone(work), id: 'older', usage: { modelCalls: 2, toolCalls: 1 } }];
  const original = structuredClone(works);
  expect(render(works)).not.toContain('Cowork 工作状态');
  expect(render(works)).not.toContain('合成问候');
  expect(render(works)).not.toContain('工作文件');
  expect(works).toEqual(original);
});

it.each(statuses)('keeps files accessible for %s work without exposing execution details', status => {
  const html = render([{ ...artifactWork, status, stopReason: '合成状态说明', plan: [{ id: 'step', title: '内部步骤', status: 'running' }], events: [{ seq: 1, at: work.createdAt, type: 'node_started', message: '内部执行事件' }] }]);
  expect(html).toContain('工作文件');
  expect(html).toContain('合成报告.html');
  expect(html).toContain('预览');
  expect(html).toContain('aria-label="预览 合成报告.html"');
  expect(html).toContain('>合成报告.html<');
  expect(html).not.toMatch(/>预览<|>打开文件<|<li/);
  expect(html).not.toMatch(/Cowork|合成问候|标准执行|内部步骤|内部执行事件|合成状态说明|模型 1|工具 0|时限|执行详情|暂停工作|继续工作|停止工作/);
});

it('shows files from earlier turns alongside new running work without a work-record picker', () => {
  const second = { ...artifactWork, id: 'second', artifacts: [{ ...artifactWork.artifacts[0], id: 'second-artifact', workId: 'second', name: '第二份报告.html' }] };
  const html = render([{ ...work, status: 'running' }, artifactWork, second]);
  expect(html).toContain('合成报告.html');
  expect(html).toContain('第二份报告.html');
  expect(html).not.toContain('查看工作记录');
});

it('keeps each steering message with its original user turn when a retry replaces the reply',()=>{
  const user:Message={id:work.userMessageId,requestId:work.requestId,conversationId:work.conversationId,role:'user',content:'任务',status:'complete',createdAt:work.createdAt};
  const first={id:'s1',text:'补充\n原文',revision:2,createdAt:work.createdAt,applied:true};
  const second={...first,id:'s2',createdAt:'2026-11-12T00:03:00Z',applied:false};
  const attempts=[{...work,id:'retry',requestId:'retry',inbox:[first,second]},{...work,inbox:[first]},
    {...work,conversationId:'other',inbox:[{...first,id:'unrelated'}]}];
  const {guidanceByUser}=groupReplyWork([user],attempts);
  expect(guidanceByUser.get(user.id)).toEqual([first,second]);
});
