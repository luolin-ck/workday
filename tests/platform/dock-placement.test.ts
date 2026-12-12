import {afterEach, describe, expect, it, vi} from 'vitest';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readDockPlacement, watchDockPlacement} from '../../src/main/platform/dock-placement';

function fixture(pinned: boolean) {
 vi.useFakeTimers();
 let notify = (_name: string) => {};
 const close = vi.fn();
 let showRecents = true;
 const readPinned = vi.fn(async () => ({pinned, showRecents}));
 const setPolicy = vi.fn();
 const stop = watchDockPlacement({readPinned, setPolicy, watch: callback => { notify = callback; return close; }});
 const change = (next: boolean, name = 'com.apple.dock.plist') => { pinned = next; notify(name); };
 return {change, readPinned, setPolicy, close, stop, hideRecents: () => { showRecents = false; }};
}
afterEach(() => vi.useRealTimers());
describe('WorkDay Dock icon on macOS', () => {
 it('only refreshes the icon on unpin, with time for the Dock to remove the old tile', async () => {
  const f = fixture(false);
  await vi.advanceTimersByTimeAsync(200);
  f.change(true, 'com.apple.finder.plist'); await vi.advanceTimersByTimeAsync(500);
  expect(f.readPinned).toHaveBeenCalledTimes(1);
  f.change(true); await vi.advanceTimersByTimeAsync(500);
  expect(f.setPolicy).not.toHaveBeenCalled();
  f.change(false); f.change(false); await vi.advanceTimersByTimeAsync(500);
  expect(f.setPolicy.mock.calls).toEqual([['accessory']]);
  await vi.advanceTimersByTimeAsync(1500);
  expect(f.setPolicy.mock.calls).toEqual([['accessory'], ['regular']]);
  f.change(false); await vi.advanceTimersByTimeAsync(1800);
  expect(f.setPolicy).toHaveBeenCalledTimes(2);
  f.stop(); expect(f.close).toHaveBeenCalledOnce();
 });
 it('keeps the last known state across a failed read and restores the icon on disposal', async () => {
  const f = fixture(true); await vi.advanceTimersByTimeAsync(100);
  f.readPinned.mockRejectedValueOnce(new Error('transient read error'));
  f.change(false); await vi.advanceTimersByTimeAsync(500);
  expect(f.setPolicy).not.toHaveBeenCalled();
  f.change(false); await vi.advanceTimersByTimeAsync(500);
  expect(f.setPolicy.mock.calls).toEqual([['accessory']]);
  f.stop(); f.change(true); await vi.advanceTimersByTimeAsync(3000);
  expect(f.setPolicy.mock.calls).toEqual([['accessory'], ['regular']]);
 });
 it('leaves the icon alone when recent applications are disabled', async () => {
  const f = fixture(true); await vi.advanceTimersByTimeAsync(100);
  f.hideRecents(); f.change(false); await vi.advanceTimersByTimeAsync(2000);
  expect(f.setPolicy).not.toHaveBeenCalled(); f.stop();
 });
 it('does not revive the icon after quitting while a refresh read is in flight', async () => {
  const f = fixture(true); await vi.advanceTimersByTimeAsync(100);
  let finish!: (value: {pinned: boolean; showRecents: boolean}) => void;
  f.readPinned.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  f.change(false); await vi.advanceTimersByTimeAsync(500);
  f.change(false); await vi.advanceTimersByTimeAsync(500);
  expect(f.readPinned).toHaveBeenCalledTimes(2);
  f.stop(); finish({pinned: false, showRecents: true}); await vi.advanceTimersByTimeAsync(1800);
  expect(f.readPinned).toHaveBeenCalledTimes(2); expect(f.setPolicy).not.toHaveBeenCalled();
 });
 it.runIf(process.platform === 'darwin')('reads exact bundle URLs and recent-app settings from the same property list', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'workday-pin-'));
  try {
   const prefs = path.join(root, 'com.apple.dock.plist');
   const tile = '<dict><key>tile-data</key><dict><key>book</key><data>AQID</data><key>bundle-identifier</key><string>local.workday.desktop</string><key>file-data</key><dict><key>_CFURLString</key><string>file:///Example%20Folder/WorkDay.app/</string></dict></dict></dict>';
   const spacer = '<dict><key>tile-type</key><string>spacer-tile</string><key>tile-data</key><dict/></dict>';
   await writeFile(prefs, `<plist version="1.0"><dict><key>persistent-apps</key><array>${spacer}${tile}</array><key>show-recents</key><false/></dict></plist>`);
   expect(await readDockPlacement(prefs, '/Example Folder/WorkDay.app')).toEqual({pinned: true, showRecents: false});
   expect(await readDockPlacement(prefs, '/Other/WorkDay.app')).toEqual({pinned: false, showRecents: false});
   await writeFile(prefs, '<plist version="1.0"><dict><key>persistent-apps</key><array/></dict></plist>');
   expect(await readDockPlacement(prefs, '/Other/WorkDay.app')).toEqual({pinned: false, showRecents: true});
   await writeFile(prefs, '<plist version="1.0"><dict/></plist>');
   await expect(readDockPlacement(prefs, '/Other/WorkDay.app')).rejects.toThrow();
  } finally { await rm(root, {recursive: true, force: true}); }
 });
});
