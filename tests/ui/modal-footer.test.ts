import { Children, createElement, isValidElement, useRef, type ReactNode, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { expect, it, vi } from 'vitest';
import { emptyContext } from '../../src/shared/types';
import { ContextPicker } from '../../src/renderer/chat/ContextPicker';
import { Modal, RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

// Use the real picker and form. Only the portal and the modal's mount effect
// need a stand-in when rendering without an active document.
const inline = vi.hoisted(() => ({ mounting: false }));
vi.mock('react', async original => {
  const react = await original<typeof import('react')>();
  return { ...react, useEffect: (setup: () => void, deps: []) =>
    inline.mounting ? react.useMemo(setup, deps) : react.useEffect(setup, deps) };
});

type Control = { children?: ReactNode; label?: string; onClick?: () => void; onChange?: (event: { target: { checked: boolean } }) => void };
function find(tree: ReactNode, matches: (element: ReactElement<Control>) => boolean): ReactElement<Control> | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<Control>(child)) continue;
    if (matches(child)) return child;
    const nested = find(child.props.children, matches);
    if (nested) return nested;
  }
}

function render(panel: string, component?: '写作' | '文档') {
  const state = {
    skills: [{ id: 'skill', name: '写作', ownerPluginId: 'pack', enabled: true, version: 2 }],
    plugins: [{ id: 'pack', name: '组件包', description: '', enabled: true, version: 1, skillIds: ['skill'], mcpIds: ['server'] }],
    mcpServers: [{ id: 'server', ownerPluginId: 'pack', name: '文档', enabled: true, configVersion: 3, tools: [{ name: 'list' }] }],
    projects: [], tasks: [], grants: component === '文档' ? [{ mcpId: 'server', scopeId: 'chat', scopeType: 'conversation',
      capabilityType: 'tool', capabilityName: 'list', configVersion: 3 }] : []
  };
  const onChange = vi.fn();
  let submit!: (event: unknown) => Promise<void>;
  function Form(props: Parameters<typeof Modal>[0]) {
    inline.mounting = true;
    try {
      const form = Modal(props).props.children;
      submit = form.props.onSubmit;
      return form;
    } finally {
      inline.mounting = false;
    }
  }
  function Picker() {
    const step = useRef(0);
    const tree = ContextPicker({ value: emptyContext(), owner: { projectId: null, conversationId: 'chat', draftKey: 'draft' },
      onChange, disabled: false, onUpload: vi.fn() });
    if (step.current === 0) {
      step.current++;
      find(tree, item => item.props.children === panel)!.props.onClick!();
    } else if (panel === '插件' && step.current === 1) {
      step.current++;
      find(tree, item => !!item.props.onClick && !!find(item.props.children, child => child.props.children === '组件包'))!.props.onClick!();
    } else if (component && step.current === 2) {
      step.current++;
      find(tree, item => typeof item.props.label === 'string' && item.props.label.startsWith(component))!.props.onChange!({ target: { checked: true } });
    }
    const modal = find(tree, item => item.type === Modal);
    return modal ? createElement(Form, modal.props as Parameters<typeof Modal>[0]) : null;
  }
  const html = renderToStaticMarkup(createElement(MantineProvider, { children: createElement(RuntimeContext.Provider,
    { value: { state } as unknown as Runtime }, createElement(Picker)) }));
  const [body, footer] = html.split('<div class="modal-footer">');
  return { body, footer, onChange, submit: () => submit({ preventDefault: vi.fn(), stopPropagation: vi.fn(), nativeEvent: {} }) };
}

it('keeps the plugin submit in the footer and rejects empty submissions even from the form', async () => {
  const { body, footer, onChange, submit } = render('插件');
  expect(body).toContain('前往插件页配置');
  expect(body).not.toContain('添加所选组件');
  expect(footer).toMatch(/取消.*<button[^>]*disabled[^>]*>.*添加所选组件/s);
  await submit();
  expect(onChange).not.toHaveBeenCalled();
});

it('enables the footer and applies only the selected component on submit', async () => {
  const { footer, onChange, submit } = render('插件', '写作');
  expect(footer).toContain('添加所选组件');
  expect(footer).not.toContain('disabled');
  expect(onChange).not.toHaveBeenCalled();
  await submit();
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...emptyContext(), skillRef: { id: 'skill', version: 2 },
    pluginRefs: [{ id: 'pack', version: 1, skillId: 'skill', mcpRefs: [] }] });
});

it('accepts a single authorized tool without a Skill', async () => {
  const { body, footer, onChange, submit } = render('插件', '文档');
  expect(body).not.toContain('前往插件页配置');
  expect(footer).not.toContain('disabled');
  await submit();
  const mcpRefs = [{ id: 'server', configVersion: 3, capabilityNames: ['list'] }];
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...emptyContext(), mcpRefs,
    pluginRefs: [{ id: 'pack', version: 1, skillId: null, mcpRefs }] });
});

it.each(['选择待办', '选择对话', 'Skill'])('uses a single done action for instant choices in %s', panel => {
  const { footer } = render(panel);
  expect(footer.match(/<button\b/g)).toHaveLength(1);
  expect(footer).toContain('完成');
  expect(footer).not.toContain('type="submit"');
});
