import { MantineProvider } from '@mantine/core';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { featuredReferences } from '../../src/renderer/plugin/featured/references';
import { PluginsPage } from '../../src/renderer/plugin/plugins';
import { ExternalSkillDialog, FeaturedResults, ExternalSkills, ReferenceDialog } from '../../src/renderer/skill/ExternalSkills';
import { createRuntimeCall } from '../../src/renderer/shared/feedback';
import { Modal, RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

vi.mock('../../src/renderer/shared/ui', async original => ({
  ...await original<typeof import('../../src/renderer/shared/ui')>(),
  Modal: vi.fn(({ title, children }) => createElement('dialog', null, createElement('h2', null, title), children)),
}));

function render(node: ReactNode, call = vi.fn()) {
  const runtime = { state: { skills: [], plugins: [], mcpServers: [] }, call } as unknown as Runtime;
  return renderToStaticMarkup(createElement(MantineProvider, { children: createElement(RuntimeContext.Provider,
    { value: runtime }, node) }));
}

it('offers one featured catalog action next to the Plugins title above the local tabs', () => {
  const call = vi.fn();
  const html = render(createElement(PluginsPage), call);
  const heading = html.slice(0, html.indexOf('role="tablist"'));
  expect(heading).toMatch(/<h1>插件<\/h1>.*<button[^>]*>.*插件市场.*<\/button>/s);
  expect(heading).toMatch(/<svg[^>]*lucide-star [^>]*aria-hidden="true".*插件市场/s);
  expect(html.match(/插件市场/g)).toHaveLength(1);
  expect(html).not.toMatch(/浏览来源|Hugging Face 官方精选|huggingface\/skills/);
  expect(html).toContain('新增 Skill');
  expect(html).toContain('Skill 列表');
  expect(call).not.toHaveBeenCalled();
});

it('keeps search and refresh in the catalog without a source label or link', () => {
  const html = render(createElement(ExternalSkills, { onBack: vi.fn(), onAdded: vi.fn() }));
  expect(html).toContain('<h1>插件市场</h1>');
  expect(html).toContain('返回插件');
  expect(html).toContain('搜索插件市场');
  expect(html).toContain('aria-label="仅刷新 Skill 列表"');
  expect(html).not.toMatch(/最近同步|<time[ >]/);
  expect(html).not.toMatch(/来源|huggingface\/skills|Hugging Face|role="tablist"/);
});

it('lists real, read-only MCP and Plugin references even before a Skill sync', () => {
  const call = vi.fn();
  const html = render(createElement(ExternalSkills, { onBack: vi.fn(), onAdded: vi.fn() }), call);
  const rows = html.match(/<article[^>]*role="listitem"[\s\S]*?<\/article>/g) ?? [];
  expect(rows).toHaveLength(4);
  expect(html).toContain('筛选类型');
  for (const [name, kind] of [['Memory', 'MCP'], ['Expo', 'Plugin'], ['Filesystem', 'MCP'], ['Temporal', 'Plugin']]) {
    const row = rows.find(row => row.includes(`aria-label="查看 ${name}"`));
    expect(row).toContain(`data-kind="${kind.toLowerCase()}"`);
    expect(row).toContain(`aria-description="${kind} · `);
    expect(row).toContain('仅供查看');
    expect(row).not.toMatch(/component-type|>MCP<|>Plugin<|已加入|安装/);
  }
  expect(html).not.toMatch(/modelcontextprotocol\/servers|openai\/plugins|huggingface\/skills/);
  expect(call).not.toHaveBeenCalled();
});

it('keeps each pinned manifest, author and full license with its read-only detail', () => {
  const call = vi.fn();
  for (const item of featuredReferences) {
    const html = render(createElement(ReferenceDialog, { item, onClose: vi.fn() }), call);
    const data = JSON.parse(item.original);
    expect(html).toContain(`data-kind="${item.kind}"`);
    expect(html).toContain(data.description);
    expect(html).toContain(item.author);
    expect(html).toContain(`https://github.com/${item.repository}/blob/${item.revision}/${item.manifest}`);
    expect(html).toContain('查看原文');
    expect(html).toContain('仅供查看');
    expect(html).not.toMatch(/<img|<script|<iframe|确认加入|立即安装/);
    expect(vi.mocked(Modal).mock.calls.at(-1)![0].onSubmit).toBeUndefined();
    expect(item.licenseText).toContain('Copyright');
    if (item.kind === 'mcp') {
      expect(data.packages[0]).toMatchObject({ identifier: item.identifier, transport: { type: 'stdio' } });
      expect(item.manifest).toBe(data.repository.subfolder + '/server.json');
      expect(item.licenseText).toMatch(/Apache-2\.0[\s\S]*MIT[\s\S]*CC-BY-4\.0/);
      expect(html).toContain('绝对路径');
      if (data.title === 'Filesystem') expect(html).toContain('允许访问的目录');
    } else {
      expect(data.skills).toBe('./skills/');
      expect(item.manifest).toBe(`plugins/${data.name}/.codex-plugin/plugin.json`);
      expect(item.licenseText).toContain('Permission is hereby granted');
      expect(html).toContain('完整的本地插件目录');
    }
  }
  expect(call).not.toHaveBeenCalled();
});

it('combines type and text filters without sharing actions between similarly named entries', () => {
  const items = [...featuredReferences, { kind: 'skill' as const, name: 'memory', description: 'Recall',
    installed: true, conflict: false }];
  const rows = (filter: string, query: string) => render(createElement(FeaturedResults, {
    items, query, filter, onOpen: vi.fn(),
  })).split('role="listitem"').slice(1);
  expect(rows('all', 'memory')).toHaveLength(2);
  expect(rows('mcp', ' SERVER-MEMORY ')).toHaveLength(1);
  expect(rows('plugin', 'memory')).toHaveLength(0);
  expect(rows('skill', 'memory')[0]).toContain('已加入');
  expect(rows('mcp', 'memory')[0]).not.toContain('已加入');
});

it('does not refresh business data when reading the external catalog or previewing', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const call = createRuntimeCall({ call: vi.fn().mockResolvedValue({ ok: true }) }, refresh, vi.fn());
  await call('skills.externalList', { refresh: false });
  await call('skills.externalList', { refresh: true });
  await call('skills.externalPreview', { name: 'papers', revision: 'a'.repeat(40) });
  await call('skills.externalOpen', {});
  expect(refresh).not.toHaveBeenCalled();
  await call('skills.externalConfirm', { token: 'selected' });
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('searches both descriptions and names, prefers existing Chinese, and leaves an empty source quiet', () => {
  const items = [
    { name: 'papers', description: 'Read abstracts', descriptionZh: '阅读论文', installed: true, conflict: false },
    { name: 'tune', description: 'Train models', installed: false, conflict: true },
  ];
  const list = (query: string, data = items) => render(createElement(FeaturedResults, {
    items: data.map(item => ({ ...item, kind: 'skill' as const })), filter: 'all', query, onOpen: vi.fn(),
  }));
  const rows = list('').split('role="listitem"').slice(1);
  expect(rows).toHaveLength(items.length);
  for (const row of rows) {
    expect(row).toContain('data-kind="skill"');
    expect(row).not.toMatch(/component-type|>Skill</);
    expect(row).toContain('aria-description="Skill · ');
    expect(row).not.toMatch(/>MCP<|>Plugin<|huggingface\/skills/);
  }
  for (const query of ['论文', ' ABSTRACTS ', 'pap']) {
    const html = list(query);
    expect(html).toContain('查看 papers');
    expect(html).toContain('阅读论文');
    expect(html).toContain('aria-label="已加入"');
    expect(html).not.toMatch(/Read abstracts|Train models|更多操作|role="group"/);
  }
  expect(list('模型')).not.toContain('role="listitem"');
  expect(list('train')).toMatch(/Train models.*aria-label="同名"/);
  expect(list('', [])).not.toMatch(/role="listitem"|role="alert"|失败|暂无/);
});

const preview = { name: 'papers', description: 'Research papers', descriptionZh: '阅读论文',
  revision: 'a'.repeat(40), content: '# Read\n![hidden](https://test.invalid/image)<script>bad()</script>',
  original: '---\nname: papers\ndescription: Research papers\n---\n# Read',
  files: ['SKILL.md', 'scripts/read.sh'], license: 'Apache-2.0', token: 'once' };

it('shows a safe preview and file list and sends only the token after explicit confirmation', async () => {
  const added = { id: 's', enabled: false };
  const call = vi.fn().mockResolvedValue(added), onAdded = vi.fn();
  const html = render(createElement(ExternalSkillDialog, { preview, onClose: vi.fn(), onAdded }), call);
  for (const text of ['阅读论文', '查看原文', '默认停用', 'scripts/read.sh', 'Apache-2.0', '<h1>Read</h1>']) expect(html).toContain(text);
  expect(html).toMatch(/<h2>.*data-kind="skill".*papers.*class="component-type">Skill<\/span>.*<\/h2>/s);
  const attribution = html.match(/<details(?![^>]*\bopen\b)[^>]*><summary>许可与归属.*?<\/details>/s)?.[0] ?? '';
  expect(attribution).toContain('huggingface/skills');
  expect(attribution).toContain('aaaaaaaa');
  expect(html.replace(attribution, '')).not.toMatch(/huggingface\/skills|aaaaaaaa/);
  expect(html).not.toMatch(/<img|<script|Research papers/);
  const dialog = vi.mocked(Modal).mock.calls.at(-1)![0];
  expect(dialog.confirmation).toBe(true);
  expect(dialog.submit).toBe('确认加入');
  expect(call).not.toHaveBeenCalled();
  await dialog.onSubmit!();
  expect(call).toHaveBeenCalledExactlyOnceWith('skills.externalConfirm', { token: 'once' });
  expect(onAdded).toHaveBeenCalledExactlyOnceWith(added);
});

it('keeps the original description and Skill type on a blocked preview without Chinese', () => {
  const html = render(createElement(ExternalSkillDialog, {
    preview: { ...preview, descriptionZh: ' ', token: null, reason: '已有同名技能' }, onClose: vi.fn(), onAdded: vi.fn(),
  }));
  expect(html).toContain('Research papers');
  expect(html).toContain('class="component-type">Skill</span>');
  expect(html).toContain('已有同名技能');
  expect(vi.mocked(Modal).mock.calls.at(-1)![0].onSubmit).toBeUndefined();
});
