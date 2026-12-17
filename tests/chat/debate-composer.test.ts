import { MantineProvider } from '@mantine/core';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { Chat } from '../../src/renderer/chat/chat';
import { composerDrafts } from '../../src/renderer/chat/composer-drafts';
import { WorkControls } from '../../src/renderer/chat/WorkInteraction';
import { DebateModels, validDebateModels } from '../../src/renderer/harness/DebateModels';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import { BUILTIN_HARNESS_IDS, type WorkSession } from '../../src/shared/cowork';
import { emptyContext, type AppState, type Source } from '../../src/shared/types';

const harness = { id: BUILTIN_HARNESS_IDS.adversarial, version: 3, hash: 'a'.repeat(64) };
const a = { sourceId: 'one', modelId: 'first' };
const b = { sourceId: 'two', modelId: 'second' };
const sources = [a, b].map(({ sourceId, modelId }) => ({
  id: sourceId, name: '源' + sourceId, enabled: true, configVersion: 1, chatModelIds: [modelId],
  models: [{ id: modelId, name: modelId, supportsTools: true }]
})) as Source[];

function render(children: ReactNode, version = 3, overrides: Partial<AppState> = {}) {
  const state = {
    sources, tasks: [], skills: [], plugins: [], knowledge: [], projects: [], drafts: [], workSessions: [],
    grants: [], mcpServers: [], defaultModel: null,
    conversations: [{ id: 'chat', projectId: null, context: emptyContext(), harness: { ...harness, version },
      restoredDrafts: [{ id: 'restored', text: '一份草稿' }] }],
    ...overrides
  };
  const value = { state, call: vi.fn(), report: vi.fn() } as unknown as Runtime;
  return renderToStaticMarkup(createElement(MantineProvider, { children: createElement(RuntimeContext.Provider, { value, children }) }));
}

afterEach(() => {
  composerDrafts.inputDrafts.delete('home:none');
  composerDrafts.pendingHarnesses.delete('home:none');
  composerDrafts.pendingContexts.delete('home:none');
});

it('allows Home to reach the dual-model dialog without a default model even for an image prompt', () => {
  composerDrafts.inputDrafts.set('home:none', '生成图片，画一个烟花');
  composerDrafts.pendingHarnesses.set('home:none', harness);
  const html = render(createElement(Chat, { conversationId: null, onProjectChange: vi.fn(), date: null }));
  expect(html.match(/<button[^>]*aria-label="发送消息"[^>]*>/)?.[0]).toMatch(/^<button(?![^>]*disabled)/);
  expect(html.includes('发送时选择双模型')).toBe(true);
});

it('uses the default workflow for an attachment-only message without needing an unrelated default model', () => {
  composerDrafts.pendingContexts.set('home:none', { ...emptyContext(),
    attachmentRefs: [{ token: 'fixture', name: 'note.txt', mime: 'text/plain', size: 32 }] });
  const chat = createElement(Chat, { conversationId: null, onProjectChange: vi.fn(), date: null });
  const html = render(chat, 3, { defaultHarness: harness });
  expect(html.includes('发送时选择双模型')).toBe(true);
  expect(html.match(/<button[^>]*aria-label="发送消息"[^>]*>/)?.[0]).toMatch(/^<button(?![^>]*disabled)/);
  expect(render(chat, 3, { defaultHarness: { ...harness, version: 2 } }).includes('发送时选择双模型')).toBe(false);
});

it('allows restored drafts to choose both models only for the new built-in version', () => {
  const chat = createElement(Chat, { conversationId: 'chat', date: null });
  const button = (version: number) => render(chat, version).match(/<button[^>]*aria-label="发送草稿：一份草稿"[^>]*>/)?.[0];
  expect(button(2)).toContain('disabled');
  expect(button(3)).toMatch(/^<button(?![^>]*disabled)/);
});

it('shows the selected participants during execution', () => {
  const work = { status: 'running', model: a, opponent: b } as WorkSession;
  const html = render(createElement(WorkControls, { work, hasText: false, busy: false, onQueue: vi.fn(), onControl: vi.fn() }));
  expect(html.includes('first')).toBe(true);
  expect(html.includes('second')).toBe(true);
});

it('requires two configured chat models and allows a text-only opponent', () => {
  const text: Source = { ...sources[1], models: [{ ...sources[1].models[0], toolPolicy: 'disabled' }] };
  expect(validDebateModels([sources[0], text], a, b)).toBe(true);
  expect(validDebateModels([sources[0], text], b, a)).toBe(false);
  expect(validDebateModels(sources, a, { ...a })).toBe(false);
  expect(validDebateModels(sources, null, b)).toBe(false);
  expect(validDebateModels(sources, a, null)).toBe(false);
  for (const patch of [{ enabled: false }, { chatModelIds: [] }, { models: [{ ...text.models[0], supportsChat: false }] }]) {
    expect(validDebateModels([sources[0], { ...text, ...patch }], a, b)).toBe(false);
  }
  expect(validDebateModels([sources[0], { ...sources[0], id: b.sourceId }], a, { ...b, modelId: a.modelId })).toBe(true);
});

it('identifies each participant by model and source in the shared selector', () => {
  const html = render(createElement(DebateModels, { model: a, opponent: b, onModel: vi.fn(), onOpponent: vi.fn() }));
  for (const label of ['模型 A', '模型 B', 'first · 源one', 'second · 源two']) expect(html.includes(label)).toBe(true);
});

it('offers a path to model setup when the user cannot select a pair', () => {
  const picker = createElement(DebateModels, { model: a, opponent: null, onModel: vi.fn(), onOpponent: vi.fn(), onConfigure: vi.fn() });
  expect(render(picker, 3, { sources: [sources[0]] }).includes('配置模型源')).toBe(true);
  expect(render(picker).includes('配置模型源')).toBe(false);
});
