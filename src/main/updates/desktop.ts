import { app, ipcMain, net, powerMonitor, type BrowserWindow } from 'electron';
import { trustedCapture } from '../screenshots/geometry';
import type { AppService } from '../service';
import { appVersion } from '../version';
import { readRelease, UpdateClient, type FetchUpdate } from './client';
import { installedBundle, stageUpdate } from './install';
import { confirmUpdateExit } from './swap';

export function registerUpdates(main: () => BrowserWindow | null, url: string, service: AppService) {
  const live = app.isPackaged ? installedBundle() : undefined;
  const abort = new AbortController();
  const request: FetchUpdate = (resource, init) => net.fetch(resource, {
    ...init, signal:AbortSignal.any([abort.signal, ...(init.signal ? [init.signal] : [])]),
  });
  const client = new UpdateClient(appVersion, () => readRelease(process.arch, request),
    (release, progress) => stageUpdate(live, release, request, progress, service), state => {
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
  ipcMain.handle('workday:update', (event, command) => {
    const window = main();
    if (!window || window.isDestroyed() || !trustedCapture(window.webContents,event,url))
      throw Error('调用来源无效');
    switch (command) {
      case 'state': return client.state;
      case 'check': return check();
      case 'install': return client.install();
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
}
