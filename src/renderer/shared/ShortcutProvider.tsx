import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { defaultShortcuts, type ShortcutBindings, type ShortcutState } from '../../shared/shortcuts';

type Preferences = ShortcutState & {
  busy: boolean;
  clearError: () => void;
  save: (bindings: ShortcutBindings) => Promise<void>;
  refresh: () => Promise<void>;
};

const ShortcutContext = createContext<Preferences | null>(null);

export function useShortcuts() {
  const context = useContext(ShortcutContext);
  if (!context) throw new Error('快捷键尚未初始化');
  return context;
}

export function ShortcutProvider({children}: {children: ReactNode}) {
  const [state, setState] = useState<ShortcutState>({bindings: defaultShortcuts, regionStatus: 'local'});
  const [busy, setBusy] = useState(true);

  const pending = useRef(false);
  async function update(bindings?: ShortcutBindings) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const api = window.workday.shortcuts;
      setState(await (bindings ? api.save(bindings) : api.get()));
    } catch {
      const error = bindings ? '无法保存快捷键，请重试。' : '无法读取快捷键，请重新打开 WorkDay。';
      setState(previous => ({...previous, error}));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  useEffect(() => { void update(); }, []);

  function clearError() {
    setState(previous => previous.error ? {...previous, error: undefined} : previous);
  }
  return <ShortcutContext.Provider value={{...state, busy, clearError, save: update, refresh: () => update()}}>
    {children}
  </ShortcutContext.Provider>;
}
