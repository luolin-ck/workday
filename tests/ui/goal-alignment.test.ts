import { MantineProvider } from '@mantine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import * as controls from '../../src/renderer/chat/WorkInteraction';
import { composerTrigger, consumeComposerTrigger, matchCommand, usesImageShortcut } from '../../src/renderer/chat/composer-commands';
import { HarnessPage } from '../../src/renderer/harness/HarnessPage';
import { RuntimeContext, type Call, type Runtime } from '../../src/renderer/shared/ui';
import { BUILTIN_HARNESS_IDS, type HarnessDefinition, type WorkSession } from '../../src/shared/cowork';

const standard = { id: BUILTIN_HARNESS_IDS.standard, version: 4, hash: 'a'.repeat(64) };
const alignment = { summary: '录音时展示全文', constraints: ['不弹窗'], criteria: ['结束后恢复月历'], assumption: '只显示最新一场', revision: 1 };
const task = (overrides: Partial<WorkSession> = {}) => ({ id: 'w', revision: 1, status: 'running', alignment, ...overrides } as WorkSession);
function render(child: ReturnType<typeof createElement>, harnesses: HarnessDefinition[] = []) {
  const state: Partial<Runtime['state']> = { projects: [], harnesses };
  const value = { state } as Runtime;
  return renderToStaticMarkup(createElement(MantineProvider, null, createElement(RuntimeContext.Provider, { value }, child)));
}
function goal(work: WorkSession, archived = false) {
  expect(controls.WorkGoal).toBeTypeOf('function');
  return render(createElement(controls.WorkGoal, { work, archived }));
}

it('shows the result and only supplied constraints, criteria and tentative assumptions', () => {
  expect(goal(task())).toMatch(/<details[^>]+open.*本次目标.*录音时展示全文.*约束.*不弹窗.*验收.*结束后恢复月历.*我暂时按.*只显示最新一场.*理解.*纠正/s);
  const minimal = goal(task({ alignment: { summary: '整理清单', revision: 1, constraints: [], criteria: [] } }));
  expect(minimal).toContain('整理清单');
  expect(minimal).not.toMatch(/约束|验收|我暂时按/);
  expect(goal(task({ alignment: undefined }))).not.toContain('本次目标');
});

it('collapses completed goals and prevents stale changes or duplicate questions', () => {
  expect(goal(task({ status: 'completed' }))).not.toMatch(/<details[^>]+open/);
  for (const status of ['completed','stopped','waiting_user','failed'] as const) {
    expect(goal(task({ status }))).not.toContain('纠正');
  }
  expect(goal(task(), true)).not.toContain('纠正');
  expect(goal(task({ revision: 2 }))).not.toContain('纠正');
  expect(goal(task({ status: 'paused' }))).toContain('纠正');
});

it('uses explicit confirmation and keeps clarification and ordinary questions answerable', () => {
  const question = (kind: NonNullable<WorkSession['question']>['kind'], options: string[]) => render(createElement(controls.WorkQuestion, {
    workId: 'w', question: { kind, options, id: 'q', prompt: '确认目标吗？', allowText: true }
  }));
  const confirm = question('goal_confirm', ['按这个做']);
  expect(confirm).toContain('按这个做');
  expect(confirm).toContain('纠正');
  expect(confirm).not.toContain('自填回答');
  expect(question('goal_clarify', ['月历'])).toMatch(/澄清.*月历.*自填回答/s);
  expect(question('question', ['月历'])).toMatch(/工作问询.*月历.*自填回答/s);
});

it('offers /对齐 only for the current standard workflow and leaves the prefix in the submitted draft', () => {
  expect(matchCommand('对齐', standard).map(c => c.id)).toEqual(['对齐']);
  expect(matchCommand('对齐', { ...standard, version: 3 })).toEqual([]);
  expect(matchCommand('对齐', { ...standard, id: BUILTIN_HARNESS_IDS.adversarial })).toEqual([]);
  expect(matchCommand('对齐')).toEqual([]);
  const text = '/对 画一张图';
  expect(consumeComposerTrigger(text, composerTrigger(text, 2, 2)!, '对齐')).toEqual({ text: '/对齐 画一张图', caret: 4 });
  expect(consumeComposerTrigger('/', composerTrigger('/', 1, 1)!, '对齐')).toEqual({ text: '/对齐 ', caret: 4 });
});

it('keeps image generation behind goal confirmation only for the current standard workflow', () => {
  expect(usesImageShortcut('/对齐 画一张图', standard)).toBe(false);
  expect(usesImageShortcut('等我确认后再画一张图', standard)).toBe(false);
  expect(usesImageShortcut('画一张图', standard)).toBe(true);
  expect(usesImageShortcut('等我确认后再画一张图', { ...standard, version: 3 })).toBe(true);
});

it('explains the approval boundary on the standard decision node only', () => {
  const graph = { nodes: [{ id: 'decision' as const, type: 'decision' as const, label: '任务判断' }] };
  const html = (version: number) => render(createElement(HarnessPage, { projectId: null }), [{
    id: standard.id, version, builtin: true, name: '标准执行', archived: false, draft: null,
    createdAt: '', updatedAt: '', description: '', versions: [{ hash: standard.hash, version, graph, publishedAt: '' }]
  }]);
  expect(html(4)).toMatch(/先确认目标.*\/对齐.*确认/s);
  expect(html(3)).not.toContain('/对齐');
});

it('pauses before editing, then sends exactly one correction to the paused task and resumes', async () => {
  const paused = task({ status: 'paused' });
  const call = vi.fn(async (op: string) => op === 'work.steer' ? { ...paused, revision: 2 } : paused);
  const edit = await controls.beginGoalEdit(call as Call, task());
  expect(call.mock.calls.map(([op]) => op)).toEqual(['work.pause']);
  await controls.finishGoalEdit(call as Call, edit, ' 只显示最近五行 ');
  expect(call.mock.calls.map(([op]) => op)).toEqual(['work.pause','work.get','work.steer','work.resume']);
  expect(call).toHaveBeenCalledWith('work.steer', { id: 'w', inputId: expect.any(String), text: '纠正：只显示最近五行' });
});

it('restores the original pause state on cancel and never reopens a stale goal', async () => {
  const paused = task({ status: 'paused' });
  const call = vi.fn(async (_op: string) => paused);
  const edit = await controls.beginGoalEdit(call as Call, task());
  await controls.finishGoalEdit(call as Call, edit);
  expect(call.mock.calls.map(([op]) => op)).toEqual(['work.pause','work.get','work.resume']);
  call.mockClear();
  const existing = await controls.beginGoalEdit(call as Call, paused);
  await controls.finishGoalEdit(call as Call, existing);
  expect(call).not.toHaveBeenCalled();
  call.mockResolvedValueOnce({ ...paused, revision: 2 });
  await expect(controls.finishGoalEdit(call as Call, existing, '修改范围')).rejects.toThrow('目标已变化');
  expect(call.mock.calls.map(([op]) => op)).toEqual(['work.get']);
});
