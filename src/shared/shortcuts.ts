export const shortcutNames = {
  quickOpen: '快速打开',
  region: '区域截图',
  scroll: '滚动截图',
};
export type ShortcutAction = keyof typeof shortcutNames;
export type ShortcutBindings = Record<ShortcutAction, string>;
export type ShortcutState = {
  bindings: ShortcutBindings;
  regionStatus: 'global' | 'local' | 'unavailable';
  error?: string;
};
export const shortcutActions = Object.keys(shortcutNames) as ShortcutAction[];
export const defaultShortcuts: ShortcutBindings = {
  quickOpen: 'Command+K',
  region: 'Command+Shift+A',
  scroll: 'Command+Shift+L',
};

// The main window historically accepted Ctrl as well as Command for the defaults.
function alternatives(action: ShortcutAction, binding: string) {
  return binding === defaultShortcuts[action] ? [binding, binding.replace('Command', 'Control')] : [binding];
}

const reserved = new Set([
  'Command+Q', 'Command+H', 'Command+M', 'Command+W', 'Command+R', 'Command+Shift+R',
  'Command+Alt+H', 'Command+Alt+I', 'Command+Control+F', 'Command+Space', 'Control+Space',
  'Command+A', 'Command+C', 'Command+V', 'Command+X', 'Command+Z', 'Command+Shift+Z',
  'Command+T', 'Control+T', 'Command+L', 'Control+L', 'Command+Shift+B', 'Control+Shift+B',
]);
const accelerator = /^(?:Command\+)?(?:Control\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|Space|F(?:[1-9]|1\d|20))$/;

export function shortcutError(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== shortcutActions.length) {
    return '快捷键设置格式无效。';
  }
  const used = new Map<string, ShortcutAction>();
  for (const action of shortcutActions) {
    const binding = (input as Record<string, unknown>)[action];
    if (typeof binding !== 'string' || !accelerator.test(binding) ||
        !/^(Command\+|Control\+|Alt\+|(?:Shift\+)?F\d)/.test(binding)) {
      return '请用 ⌘、⌃ 或 ⌥ 搭配字母、数字或空格，也可按功能键。';
    }
    if (reserved.has(binding)) return '这个组合键已有常用操作，请换一组。';
    for (const candidate of alternatives(action, binding)) {
      const previous = used.get(candidate);
      if (previous) return '「' + shortcutNames[previous] + '」和「' + shortcutNames[action] + '」的快捷键重复，请换一组。';
      used.set(candidate, action);
    }
  }
}

export type ShortcutEvent = Pick<KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'repeat' | 'isComposing' | 'defaultPrevented'
> & Partial<Pick<KeyboardEvent, 'code' | 'keyCode'>>;

export function shortcutFromEvent(event: ShortcutEvent) {
  // Option and Shift can change event.key to a symbol. Use the physical key when available.
  const physical = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code ?? '');
  const key = physical?.[1] ?? physical?.[2] ?? (event.key === ' ' ? 'Space' : event.key.toUpperCase());
  return [
    event.metaKey && 'Command', event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', key,
  ].filter(Boolean).join('+');
}

export function shortcutMatches(event: ShortcutEvent, action: ShortcutAction, bindings: ShortcutBindings) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.keyCode === 229) return false;
  return alternatives(action, bindings[action]).includes(shortcutFromEvent(event));
}

const symbols: Record<string, string> = {Command:'⌘', Control:'⌃', Alt:'⌥', Shift:'⇧', Space:'空格'};
export function shortcutLabel(binding: string) {
  return binding.split('+').map(key => symbols[key] ?? key).join('');
}

export function ariaShortcuts(action: ShortcutAction, binding: string) {
  return alternatives(action, binding).map(key => key.replace('Command', 'Meta')).join(' ');
}
