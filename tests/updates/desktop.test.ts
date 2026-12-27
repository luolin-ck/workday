import os from 'node:os';
import {afterEach, expect, it, vi} from 'vitest';
import type {BrowserWindow} from 'electron';
import type {AppService} from '../../src/main/service';
import {appVersion} from '../../src/main/version';
import {fixture} from '../fixtures/chat-service';

const {getAppPath, handle, request, stageUpdate, once, relaunch, quit} = vi.hoisted(() => ({
  once:vi.fn<(name:string, listener:()=>void)=>void>(),
  getAppPath: vi.fn(), handle: vi.fn(), request: vi.fn(), stageUpdate: vi.fn(), relaunch:vi.fn(), quit:vi.fn(),
}));
vi.mock('electron', () => ({
  app: {isPackaged:false, getAppPath, once, relaunch, quit},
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
const release = () => Response.json({
  version:'99.0.0', arch:process.arch, sha256:'a'.repeat(64), size:1, notes:'',
});
async function desktop({bundle=live, data, entry, binary='Electron', platform='darwin'}:{
  bundle?:string; data?:string; entry?:string; binary?:string; platform?:string;
} = {}) {
  vi.useFakeTimers();
  vi.stubGlobal('process', Object.create(process, {
    platform:{value:platform}, execPath:{value:bundle + '/Contents/MacOS/' + binary},
    env:{value:{...process.env, WORKDAY_DATA_DIR:data}},
    argv:{value:['Electron','--workday-update-ready=.workday-update-123456']},
  }));
  getAppPath.mockReturnValue(entry ?? bundle + '/Contents/Resources/app');
  request.mockImplementation(async () => release());
  const {registerUpdates} = await import('../../src/main/updates/desktop');
  const url = 'file:///fixture.html';
  const sender = {mainFrame:{url}, getURL:() => url, send:vi.fn()};
  const window = {webContents:sender, isDestroyed:() => false} as unknown as BrowserWindow;
  const service = {reserveUpdate:vi.fn(() => true), cancelUpdate:vi.fn()};
  const restart = registerUpdates(() => window, url, service as unknown as AppService, vi.fn());
  const command = (action:string) => handle.mock.calls[0][1]({sender, senderFrame:sender.mainFrame}, action);
  return {restart, command, service};
}

it.each([
  {kind:'system installation', bundle:live, enabled:true},
  {kind:'user installation', bundle:os.homedir() + live, enabled:true},
  {kind:'isolated data', bundle:live, data:'/tmp/fixture'},
  {kind:'development entry', bundle:live, entry:'/project/WorkDay'},
  {kind:'other executable', bundle:live, binary:'Other'},
  {kind:'download', bundle:'/Downloads/WorkDay.app'},
  {kind:'staged copy', bundle:'/Applications/.workday-update-123456/WorkDay.app'},
  {kind:'other platform', bundle:live, platform:'linux'},
])('only enables background checks, installation and restart for a real Mac app ($kind)', async options => {
  const {bundle, enabled=false} = options;
  const {restart, command} = await desktop(options);
  expect(!!restart).toBe(enabled);
  await vi.advanceTimersByTimeAsync(4000);
  expect.soft(request).toHaveBeenCalledTimes(enabled ? 1 : 0);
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

it('waits for a backup and restarts the current app once without the previous update token', async () => {
  const {service:workday} = await fixture();
  const {service, restart} = await desktop();
  service.reserveUpdate.mockImplementation(() => workday.reserveUpdate());
  const backup = workday.call('data.backup',{});
  expect(restart!()).toContain('稍后');
  expect(relaunch).not.toHaveBeenCalled();
  expect(quit).not.toHaveBeenCalled();
  await backup;
  expect(restart!()).toBeUndefined();
  expect(service.reserveUpdate).toHaveBeenCalledTimes(2);
  expect(relaunch).toHaveBeenCalledExactlyOnceWith({args:[]});
  expect(relaunch).toHaveBeenCalledBefore(quit);
  expect(quit).toHaveBeenCalledOnce();
  expect(service.cancelUpdate).not.toHaveBeenCalled();
  for (const [name,listener] of once.mock.calls) if (name==='before-quit') listener();
  expect(restart!()).toBeTruthy();
  expect(relaunch).toHaveBeenCalledOnce();
});

it('releases the reservation without quitting when relaunch fails', async () => {
  const {service, restart} = await desktop();
  relaunch.mockImplementationOnce(() => { throw Error('private path'); });
  expect(restart!()).toMatch(/手动|重新打开/);
  expect(service.cancelUpdate).toHaveBeenCalledOnce();
  expect(quit).not.toHaveBeenCalled();
});

it('blocks restart while installation is queued behind a check, downloading or committing', async () => {
  const {service, command, restart} = await desktop();
  await command('check');
  let finishCheck!: (value: Response) => void;
  let finishStage!: () => void;
  request.mockReturnValueOnce(new Promise<Response>(resolve => { finishCheck = resolve; }));
  stageUpdate.mockReturnValueOnce(new Promise<void>(resolve => { finishStage = resolve; }));
  const checking = command('check');
  const installing = command('install');
  expect(restart!()).toContain('更新');
  finishCheck(release());
  await checking;
  await vi.advanceTimersByTimeAsync(0);
  expect(stageUpdate).toHaveBeenCalledOnce();
  expect(restart!()).toContain('更新');
  finishStage();
  expect((await installing).status).toBe('installing');
  expect(restart!()).toContain('更新');
  expect(service.reserveUpdate).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
});

it('allows restart after a failed update releases the download', async () => {
  const {command, restart} = await desktop();
  await command('check');
  stageUpdate.mockRejectedValueOnce(Error('download failed'));
  expect((await command('install')).status).toBe('error');
  expect(restart!()).toBeUndefined();
  expect(relaunch).toHaveBeenCalledOnce();
  expect(quit).toHaveBeenCalledOnce();
});
