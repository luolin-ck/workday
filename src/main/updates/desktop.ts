import { app, ipcMain, Menu, MenuItem, net, powerMonitor, type BrowserWindow } from 'electron';
import { trustedCapture } from '../screenshots/geometry';
import type { AppService } from '../service';
import { appVersion } from '../version';
import { readRelease, UpdateClient, type FetchUpdate } from './client';
import { stageUpdate } from './install';
import { confirmUpdateExit, installedBundle } from './swap';

function registerUpdateMenu(main: () => BrowserWindow | null, url: string, showMain: () => void) {
  const menu = Menu.getApplicationMenu() ?? Menu.buildFromTemplate([
    {role:'appMenu'}, {role:'fileMenu'}, {role:'editMenu'}, {role:'viewMenu'}, {role:'windowMenu'},
  ]);
  let pending = false;
  let ready: Electron.WebContents | undefined;
  function deliver() {
    const window = main();
    if (!pending || !window || window.isDestroyed() || window.webContents !== ready || ready.getURL() !== url) return;
    pending = false;
    ready.send('workday:check-updates');
  }
  // The app menu can be used before the main window has mounted, or after it was closed.
  ipcMain.on('workday:update-ready', event => {
    const window = main();
    if (!window || window.isDestroyed() || !trustedCapture(window.webContents, event, url)) return;
    ready = event.sender;
    ready.once('did-start-loading', () => { if (ready === event.sender) ready = undefined; });
    deliver();
  });
  menu.items[0].submenu!.insert(1, new MenuItem({
    id:'workday-check-updates', label:'检查更新…',
    click:() => {
      pending = true;
      showMain();
      deliver();
    },
  }));
  Menu.setApplicationMenu(menu);
}

export function registerUpdates(main: () => BrowserWindow | null, url: string, service: AppService, showMain: () => void) {
  if (process.platform === 'darwin') registerUpdateMenu(main, url, showMain);
  const live = installedBundle(app.getAppPath());
  const abort = new AbortController();
  const request: FetchUpdate = (resource, init) => net.fetch(resource, {
    ...init, signal:AbortSignal.any([abort.signal, ...(init.signal ? [init.signal] : [])]),
  });
  const client = new UpdateClient(appVersion, () => readRelease(process.arch, request),
    (release, progress) => stageUpdate(live, appVersion, release, request, progress, service, abort.signal), state => {
      if (abort.signal.aborted) return;
      const window = main();
      if (window && !window.isDestroyed() && window.webContents.getURL() === url)
        window.webContents.send('workday:update-state', state);
      if (state.status === 'installing') setImmediate(() => app.quit());
    });
  let last = 0;
  const check = () => {
    last = Date.now();
    return client.check();
  };
  // An install queued behind a background check has no download state or service lock yet.
  let install: ReturnType<UpdateClient['install']> | undefined;
  ipcMain.handle('workday:update', (event, command) => {
    const window = main();
    if (!window || window.isDestroyed() || !trustedCapture(window.webContents,event,url))
      throw Error('调用来源无效');
    switch (command) {
      case 'state': return client.state;
      case 'check-on-entry': return live ? check() : client.state;
      case 'check': return check();
      case 'install': return install ??= client.install().finally(() => { install = undefined; });
      default: throw Error('无效的更新操作');
    }
  });
  // Never make background release requests from development or isolated test data.
  const interval = 4 * 60 * 60 * 1000;
  const refresh = () => { if (Date.now() - last >= interval) void check(); };
  if (live) {
    const first = setTimeout(refresh, 4000);
    const periodic = setInterval(refresh, 15 * 60 * 1000);
    powerMonitor.on('resume', refresh);
    app.once('before-quit', () => {
      clearTimeout(first);
      clearInterval(periodic);
      powerMonitor.off('resume',refresh);
    });
  }
  app.once('before-quit', () => {
    ipcMain.removeHandler('workday:update');
    abort.abort();
  });
  app.once('quit', confirmUpdateExit);

  if (!live) return;
  return function restartAfterPermission() {
    if (abort.signal.aborted) return 'WorkDay 正在退出。';
    if (install || client.state.status === 'installing') return '正在更新，请等待更新完成。';
    if (!service.reserveUpdate()) return '还有任务正在进行，请稍后重试。';
    try {
      // Relaunch the same executable without replaying a previous update's ready marker.
      app.relaunch({args:[]});
    } catch {
      service.cancelUpdate();
      return '无法重启，请退出后重新打开 WorkDay。';
    }
    app.quit();
  };
}
