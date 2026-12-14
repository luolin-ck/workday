import { UnstyledButton } from '@mantine/core';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  defaultShortcuts, shortcutActions, shortcutFromEvent, shortcutLabel, shortcutNames, type ShortcutAction,
} from '../../shared/shortcuts';
import { useShortcuts } from '../shared/ShortcutProvider';

export function ShortcutSettings() {
  const {bindings, regionStatus, busy, save, error, clearError} = useShortcuts();
  const [editing, setEditing] = useState<ShortcutAction>();
  const [recordError, setRecordError] = useState('');
  const recording = useRef<Promise<void> | null>(null);
  const changed = shortcutActions.some(action => bindings[action] !== defaultShortcuts[action]);

  function cancel() {
    if (!recording.current) return;
    recording.current = null;
    setEditing(undefined);
    void window.workday.shortcuts.recording(false).catch(() => setRecordError('无法恢复快捷键，请重新打开 WorkDay。'));
  }
  useEffect(() => {
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, []);

  function start(action: ShortcutAction) {
    if (editing === action) return cancel();
    clearError();
    setRecordError('');
    setEditing(action);
    const request = window.workday.shortcuts.recording(true);
    recording.current = request;
    void request.catch(() => {
      if (recording.current !== request) return;
      cancel();
      setRecordError('无法开始录入，请重试。');
    });
  }

  async function capture(event: KeyboardEvent<HTMLButtonElement>, action: ShortcutAction) {
    if (editing !== action || !recording.current) return;
    if (event.key === 'Tab') return cancel();
    event.stopPropagation();
    event.preventDefault();
    if (event.key === 'Escape') return cancel();
    if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229 ||
        ['Meta','Control','Alt','Shift'].includes(event.key)) return;
    const binding = shortcutFromEvent(event.nativeEvent);
    const request = recording.current;
    // A blur or another click can end recording before the native menu is suspended.
    try { await request; } catch { return; }
    if (request !== recording.current) return;
    cancel();
    await save({...bindings, [action]: binding});
  }

  const warning = recordError || error || (regionStatus === 'unavailable' && '区域截图快捷键已被占用，暂时只能在 WorkDay 内使用。');
  return <section className="shortcut-settings" aria-label="快捷键">
    <div className="shortcut-heading">
      <h2>快捷键</h2>
      <UnstyledButton type="button" disabled={busy || (!changed && !error)} onClick={() => {
        setRecordError('');
        void save(defaultShortcuts);
      }}>恢复默认</UnstyledButton>
    </div>
    {shortcutActions.map(action => {
      const active = editing === action;
      const name = shortcutNames[action];
      const label = shortcutLabel(bindings[action]);
      return <div key={action} className="shortcut-row">
        <span>{name}</span>
        <span className="muted" id={action + '-scope'}>
          {active ? '按 Esc 取消' : action === 'region' && regionStatus === 'global' ? '全局' : '应用内'}
        </span>
        <UnstyledButton type="button" className="shortcut-key" disabled={busy}
          aria-label={'修改' + name + '快捷键'} aria-pressed={active} aria-describedby={action + '-scope ' + action + '-key'}
          title={active ? '按 Esc 取消' : '点击修改' + name + '快捷键'}
          onClick={event => { event.currentTarget.focus(); start(action); }}
          onBlur={cancel} onKeyDown={event => void capture(event, action)}>
          <kbd id={action + '-key'}>{active ? '请按组合键' : label}</kbd>
        </UnstyledButton>
      </div>;
    })}
    {!editing && !busy && warning && <p role="alert">{warning}</p>}
  </section>;
}
