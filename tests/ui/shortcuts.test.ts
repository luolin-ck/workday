import { expect, it } from 'vitest';
import {
  defaultShortcuts, shortcutError, shortcutFromEvent, shortcutLabel, shortcutMatches,
} from '../../src/shared/shortcuts';

const key = {
  key: 'k', code: 'KeyK', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false,
  isComposing: false, repeat: false, defaultPrevented: false,
};

it('retains Ctrl+K for default Quick Open and matches custom combinations exactly', () => {
  const ctrlK = {...key, metaKey: false, ctrlKey: true};
  expect(shortcutMatches(ctrlK, 'quickOpen', defaultShortcuts)).toBe(true);
  const bindings = {...defaultShortcuts, quickOpen: 'Control+Alt+K'};
  expect(shortcutMatches(key, 'quickOpen', bindings)).toBe(false);
  expect(shortcutMatches(ctrlK, 'quickOpen', bindings)).toBe(false);
  const custom = {...ctrlK, altKey: true, key: '˚'};
  expect(shortcutMatches(custom, 'quickOpen', bindings)).toBe(true);
  for (const flag of [{isComposing:true}, {keyCode:229}, {repeat:true}, {defaultPrevented:true}, {shiftKey:true}]) {
    expect(shortcutMatches({...custom, ...flag}, 'quickOpen', bindings)).toBe(false);
  }
});

it('records physical letters and digits even with Option, Shift or a non-Latin layout', () => {
  expect(shortcutFromEvent({...key, altKey:true, key:'π', code:'KeyP'})).toBe('Command+Alt+P');
  expect(shortcutFromEvent({...key, shiftKey:true, key:'!', code:'Digit1'})).toBe('Command+Shift+1');
  expect(shortcutFromEvent({...key, metaKey:false, key:'F8', code:'F8'})).toBe('F8');
  expect(shortcutFromEvent({...key, key:' ', code:'Space'})).toBe('Command+Space');
  expect(shortcutLabel('Control+Alt+Shift+7')).toBe('⌃⌥⇧7');
  expect(shortcutLabel('Command+Shift+A')).toBe('⌘⇧A');
});

it('rejects accidental plain input, menu keys, malformed files and duplicate shortcuts including aliases', () => {
  expect(shortcutError(defaultShortcuts)).toBeUndefined();
  for (const quickOpen of ['P','Shift+P','Command','Command+Command+P','Command+Q','Command+C','Command+T','Command+Shift+B','Alt+F99']) {
    expect(shortcutError({...defaultShortcuts,quickOpen}),quickOpen).toBeTruthy();
  }
  expect(shortcutError({...defaultShortcuts,region:'Command+K'})).toContain('快速打开');
  expect(shortcutError({...defaultShortcuts,region:'Control+K'})).toBeTruthy();
  expect(shortcutError({...defaultShortcuts,quickOpen:'Alt+A'})).toContain('「截图」');
  expect(shortcutError({...defaultShortcuts,region:'Alt+Q'})).toBeUndefined();
  for (const data of [null, {}, [], {...defaultShortcuts,scroll:'Alt+Q'}, {...defaultShortcuts,region:1}, {...defaultShortcuts,extra:'Command+J'}]) {
    expect(shortcutError(data)).toBeTruthy();
  }
});
