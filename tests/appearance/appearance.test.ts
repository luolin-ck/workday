import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPEARANCE_KEY, applyAppearance, defaultAppearance, parseAppearance, readAppearance, saveAppearance, watchSystemScheme } from '../../src/renderer/shared/appearance';
import { createAppearanceStorage } from '../../src/renderer/shared/appearance-storage';

function memory(initial?: unknown) {
  let record = initial;
  return { read: vi.fn(async () => record), write: vi.fn(async (value: unknown) => { record = value; }) };
}
const legacy = (value: unknown = null) => ({ getItem: vi.fn(() => value === null ? null : JSON.stringify(value)), removeItem: vi.fn() });
const oldPreset: { theme: string; background: string } = JSON.parse('{"theme":"blue","background":"data:image/png;base64,AA=="}');
afterEach(() => vi.unstubAllGlobals());

describe('atomic local appearance preferences', () => {
  it('defaults to compact paper and writes only the v2 choice and density', async () => {
    const storage = memory();
    expect(await readAppearance(storage, legacy())).toEqual({ appearance: { theme: 'mono', density: 'compact' } });
    expect(await storage.read()).toEqual({ schemaVersion: 2, theme: 'mono', density: 'compact' });
  });

  it.each(['mono', 'dark', 'system'] as const)('round trips %s without rewriting valid records', async theme => {
    const storage = memory();
    for (const density of ['compact', 'standard'] as const) {
      storage.write.mockClear();
      await saveAppearance(storage, { theme, density });
      expect(await storage.read()).toEqual({ schemaVersion: 2, theme, density });
      expect(await readAppearance(storage, legacy())).toEqual({ appearance: { theme, density } });
      expect(storage.write).toHaveBeenCalledOnce();
    }
  });

  it.each([
    [{ theme: 'mono' }, 'mono'], [oldPreset, 'mono'], [{ theme: 'other' }, 'mono'],
    [{ theme: 'custom', custom: { surface: '#757575' } }, 'dark'],
    [{ theme: 'custom', custom: { surface: '#767676' } }, 'mono'],
    [{ theme: 'custom', custom: { surface: '#0000FF', fontScale: 2 } }, 'dark'],
    [{ theme: 'custom', custom: { surface: '#00FF00' } }, 'mono'],
    [{ theme: 'custom', custom: { surface: '#00000z' } }, 'mono'],
    [{ theme: 'custom' }, 'mono']
  ] as const)('migrates v1 %j and discards obsolete fields', async (fields, theme) => {
    const storage = memory({ schemaVersion: 1, ...fields, density: 'standard', background: new Blob(['ignored']) });
    const old = legacy();
    expect(await readAppearance(storage, old)).toEqual({ appearance: { theme, density: 'standard' } });
    expect(await storage.read()).toEqual({ schemaVersion: 2, theme, density: 'standard' });
    expect(old.getItem).not.toHaveBeenCalled();
  });

  it('keeps a migrated v1 choice in memory if writing it fails', async () => {
    const previous = { schemaVersion: 1, theme: 'custom', custom: { surface: '#18191c' } };
    const storage = memory(previous);
    storage.write.mockRejectedValueOnce(Error('abort'));
    const result = await readAppearance(storage, legacy());
    expect(result.appearance).toEqual({ theme: 'dark', density: 'compact' });
    expect(result.error).toContain('原设置保留');
    expect(await storage.read()).toBe(previous);
  });

  it.each([oldPreset, { theme: 'forest', background: 'invalid' }, { theme: 'mono' }])('migrates localStorage %j only after a committed write', async value => {
    const storage = memory(), old = legacy(value);
    expect(await readAppearance(storage, old)).toEqual({ appearance: { theme: 'mono', density: 'compact' } });
    expect(storage.write).toHaveBeenCalledWith({ schemaVersion: 2, theme: 'mono', density: 'compact' });
    expect(old.removeItem).toHaveBeenCalledWith(APPEARANCE_KEY);
    expect(storage.write.mock.invocationCallOrder[0]).toBeLessThan(old.removeItem.mock.invocationCallOrder[0]);
  });

  it('keeps the local source if migration fails', async () => {
    const storage = memory(), old = legacy(oldPreset);
    storage.write.mockRejectedValueOnce(Error('abort'));
    const result = await readAppearance(storage, old);
    expect(result.appearance).toEqual(defaultAppearance());
    expect(result.error).toContain('原设置保留');
    expect(old.removeItem).not.toHaveBeenCalled();
  });

  it('never resurrects an old preference after a committed record, even if cleanup fails', async () => {
    const storage = memory(), old = legacy(oldPreset);
    old.removeItem.mockImplementation(() => { throw Error('disabled'); });
    expect((await readAppearance(storage, old)).error).toBeUndefined();
    await saveAppearance(storage, { theme: 'system', density: 'standard' });
    expect((await readAppearance(storage, old)).appearance.theme).toBe('system');
    expect(old.getItem).toHaveBeenCalledTimes(1);
  });

  it('recovers the legacy view if opening IndexedDB fails', async () => {
    const old = legacy(oldPreset);
    const result = await readAppearance({ read: async () => { throw Error('open failed'); }, write: vi.fn() }, old);
    expect(result.appearance).toEqual(defaultAppearance());
    expect(result.error).toContain('open failed');
    expect(old.removeItem).not.toHaveBeenCalled();
  });

  it.each([null, {}, { schemaVersion: 3, theme: 'mono', density: 'compact' },
    { schemaVersion: 2, theme: 'dark' }, { schemaVersion: 2, theme: 'invalid', density: 'compact' },
    { schemaVersion: 2, theme: 'mono', density: 'invalid' }, { schemaVersion: 2, theme: 'dark', density: 'standard', custom: {} },
    { schemaVersion: 2, theme: 'dark', density: 'compact', background: null }
  ])('preserves damaged or future records without reading stale localStorage %j', async record => {
    const storage = memory(record), old = legacy(oldPreset);
    const result = await readAppearance(storage, old);
    expect(result.error).toBeTruthy();
    expect(result.appearance).toEqual(defaultAppearance());
    expect(storage.write).not.toHaveBeenCalled();
    expect(old.getItem).not.toHaveBeenCalled();
  });

  it('preserves current storage on a failed write and rejects unknown fields', async () => {
    const previous = { schemaVersion: 2, ...defaultAppearance() };
    const storage = memory(previous);
    storage.write.mockRejectedValueOnce(Error('quota'));
    await expect(saveAppearance(storage, { theme: 'dark', density: 'compact' })).rejects.toThrow('原设置保留');
    expect(await storage.read()).toBe(previous);
    const invalid = { ...defaultAppearance(), injected: true };
    expect(parseAppearance(invalid)).toBeNull();
    await expect(saveAppearance(storage, invalid)).rejects.toThrow('无效');
    expect(storage.write).toHaveBeenCalledOnce();
  });
});

describe('system color scheme', () => {
  it('separates the stored choice from the actual palette, native scheme and density', () => {
    const values = new Map<string, string>();
    const root = { dataset: {}, style: { setProperty: (k: string, v: string) => values.set(k, v) } } as unknown as HTMLElement;
    for (const [choice, dark, resolved] of [
      ['system', true, 'dark'], ['system', false, 'mono'], ['dark', false, 'dark'], ['mono', true, 'mono']
    ] as const) {
      applyAppearance(root, { theme: choice, density: 'compact' }, dark);
      expect(root.dataset).toEqual({ theme: resolved, appearance: choice });
      expect(root.style.colorScheme).toBe(resolved === 'dark' ? 'dark' : 'light');
      expect(values.get('--surface')).toBe(resolved === 'dark' ? '#18191c' : '#ffffff');
      expect(values.get('--text-content')).toBe('13px');
    }
  });

  it('reads live media changes and detaches the same listener on cleanup', () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    const matchMedia = vi.fn(() => media);
    vi.stubGlobal('window', { matchMedia });
    const root = { dataset: {}, style: { setProperty: vi.fn() } } as unknown as HTMLElement;
    const update = () => applyAppearance(root, { theme: 'system', density: 'standard' });
    const stop = watchSystemScheme(update);
    update();
    expect(matchMedia).toHaveBeenCalledWith('(prefers-color-scheme: dark)');
    expect(root.dataset.theme).toBe('mono');
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    expect(root.dataset.theme).toBe('dark');
    stop();
    media.matches = false;
    media.dispatchEvent(new Event('change'));
    expect(root.dataset.theme).toBe('dark');
  });
});

describe('native transaction boundary', () => {
  it('does not treat request success as commit, and reports a subsequent abort', async () => {
    const tx = { objectStore: () => ({ put: () => request }), oncomplete: null as null | (() => void), onabort: null as null | (() => void), onerror: null as null | (() => void) };
    const request = { result: 'current', onsuccess: null as null | (() => void) };
    const close = vi.fn(); const db = { transaction: () => tx, close };
    const open = { result: db, onsuccess: null as null | (() => void) };
    const storage = createAppearanceStorage({ open: () => open } as unknown as IDBFactory);
    let settled = false; const pending = storage.write({ schemaVersion: 2, ...defaultAppearance() }).then(() => { settled = true; });
    const assertion = expect(pending).rejects.toThrow('原设置保留');
    open.onsuccess!(); await new Promise(resolve => setTimeout(resolve, 0)); request.onsuccess!(); await Promise.resolve();
    expect(settled).toBe(false); tx.onabort!(); await assertion; expect(close).toHaveBeenCalledOnce();
  });
});
