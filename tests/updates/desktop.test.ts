import os from 'node:os';
import {afterEach, expect, it, vi} from 'vitest';
import type {BrowserWindow} from 'electron';
import type {AppService} from '../../src/main/service';
import {appVersion} from '../../src/main/version';

const {getAppPath, handle, request, stageUpdate, once} = vi.hoisted(() => ({
  once:vi.fn<(name:string, listener:()=>void)=>void>(),
  getAppPath: vi.fn(), handle: vi.fn(), request: vi.fn(), stageUpdate: vi.fn(),
}));
vi.mock('electron', () => ({
  app: {isPackaged:false, getAppPath, once},
  ipcMain: {on:vi.fn(), handle, removeHandler:vi.fn()}, net: {fetch:request}, powerMonitor: {on:vi.fn(),off:vi.fn()},
  Menu: {getApplicationMenu:() => ({items:[{submenu:{insert:vi.fn()}}]}), setApplicationMenu:vi.fn()},
  MenuItem: class {},
}));
vi.mock('../../src/main/updates/install', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/main/updates/install')>(), stageUpdate,
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

const live = '/Applications/WorkDay.app';
it.each([
  {kind:'system installation', bundle:live, enabled:true},
  {kind:'user installation', bundle:os.homedir() + live, enabled:true},
  {kind:'isolated data', bundle:live, data:'/tmp/fixture'},
  {kind:'development entry', bundle:live, entry:'/project/WorkDay'},
  {kind:'other executable', bundle:live, binary:'Other'},
  {kind:'download', bundle:'/Downloads/WorkDay.app'},
  {kind:'staged copy', bundle:'/Applications/.workday-update-123456/WorkDay.app'},
  {kind:'other platform', bundle:live, platform:'linux'},
])('only enables background checks and installation for a real Mac app ($kind)', async ({
  bundle, enabled = false, data, entry, binary = 'Electron', platform = 'darwin',
}) => {
  vi.useFakeTimers();
  vi.stubGlobal('process', Object.create(process, {
    platform:{value:platform}, execPath:{value:bundle + '/Contents/MacOS/' + binary},
    env:{value:{...process.env, WORKDAY_DATA_DIR:data}},
  }));
  getAppPath.mockReturnValue(entry ?? bundle + '/Contents/Resources/app');
  request.mockImplementation(async () => Response.json({
    version:'99.0.0', arch:process.arch, sha256:'a'.repeat(64), size:1, notes:'',
  }));
  const {registerUpdates} = await import('../../src/main/updates/desktop');
  const url = 'file:///fixture.html';
  const sender = {mainFrame:{url}, getURL:() => url, send:vi.fn()};
  const window = {webContents:sender, isDestroyed:() => false} as unknown as BrowserWindow;
  registerUpdates(() => window, url, {} as AppService, vi.fn());
  await vi.advanceTimersByTimeAsync(4000);
  expect.soft(request).toHaveBeenCalledTimes(enabled ? 1 : 0);
  const command = (action:string) => handle.mock.calls[0][1]({sender, senderFrame:sender.mainFrame}, action);
  expect((await command('check-on-entry')).status).toBe(enabled ? 'available' : 'idle');
  expect(request).toHaveBeenCalledTimes(enabled ? 2 : 0);
  expect((await command('check')).status).toBe('available');
  await command('install');
  const args=stageUpdate.mock.calls[0];
  expect(args[0]).toBe(enabled ? bundle : undefined);
  expect(args[1]).toBe(appVersion);
  const signal=args[6];
  expect(signal.aborted).toBe(false);
  for (const [name,listener] of once.mock.calls) if (name==='before-quit') listener();
  expect(signal.aborted).toBe(true);
});
