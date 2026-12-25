import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectBrowser } from '../../src/main/browser/project-browser';

const decode = vi.hoisted(() => vi.fn(() => ({ isEmpty: (): boolean => false })));
vi.mock('electron', () => ({
  screen: { getDisplayMatching: () => ({ scaleFactor: 2 }) },
  nativeImage: { createFromBuffer: decode },
  dialog: { showMessageBox: async () => ({ response: 1 }) },
  session: { fromPartition: () => ({
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {},
  }) },
  WebContentsView: class {
    visible = false;
    setVisible(value: boolean) { this.visible = value; }
    getVisible() { return this.visible; }
    setBounds() {}
    webContents = contents();
  },
}));

// Only the PNG signature and IHDR dimensions are consumed before the mocked native decoder.
function png(width = 1200, height = 8000) {
  const bytes = Buffer.alloc(33);
  bytes.write('89504e470d0a1a0a0000000d49484452', 'hex');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return { data: bytes.toString('base64') };
}
function contents() {
  let url = '', attached = false, closed = false;
  const debuggerApi = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: vi.fn(() => { attached = true; }),
    detach: vi.fn(() => { attached = false; }),
    sendCommand: vi.fn(async (method: string, _params?: object): Promise<unknown> =>
      method === 'Page.getLayoutMetrics' ? { cssContentSize: { width: 480, height: 3200 } } : png()),
  });
  return Object.assign(new EventEmitter(), {
    debugger: debuggerApi,
    isDevToolsOpened: vi.fn(() => false),
    isDestroyed: () => closed,
    isLoadingMainFrame: vi.fn(() => false),
    getTitle: () => '', getURL: () => url, getZoomFactor: () => 1.25,
    loadURL: async (next: string) => { url = next; },
    setWindowOpenHandler() {},
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    close() { closed = true; },
  });
}
async function setup() {
  let wc!: ReturnType<typeof contents>;
  const win = {
    webContents: { send() {}, getZoomFactor: () => 1 },
    contentView: { addChildView(v: { webContents: typeof wc }) { wc = v.webContents; }, removeChildView() {} },
    isDestroyed: () => false, isVisible: vi.fn(() => true), isMinimized: vi.fn(() => false),
    getContentBounds: () => ({ width: 900, height: 800 }), getBounds: () => ({ x: 0, y: 0, width: 900, height: 800 }),
  };
  const conversationId=randomUUID(),requestId=randomUUID();
  const scope = { projectId: null, conversationId, draftKey: conversationId };
  const host = new ProjectBrowser(win as never, { store: { get: () => ({projectId:null,activeRequestId:requestId}) } } as never);
  await host.command(scope, { type: 'state' });
  const { activeId: id } = await host.command(scope, { type: 'open', target: { kind: 'link', url: 'https://example.org/' } });
  const bounds = { type: 'bounds', id, x: 20, y: 20, width: 600, height: 420 };
  await host.command(scope, bounds);
  return { host, win, scope, requestId, bounds, id, wc, client: wc.debugger };
}
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('按网页缩放把整页 CSS 尺寸转为 DIP，只渲染一次，保留原有 AI 授权', async () => {
  const { host, scope, requestId, client } = await setup();
  const grant = await host.bindTab({...scope,requestId})!.acquire(new AbortController().signal);
  expect(grant).toBeTruthy();
  const image = await host.captureFullPage();
  expect(image).toBe(decode.mock.results[0].value);
  expect(client.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Page.getLayoutMetrics', 'Page.captureScreenshot']);
  expect(client.sendCommand).toHaveBeenLastCalledWith('Page.captureScreenshot', {
    format: 'png', fromSurface: true, captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: 600, height: 4000, scale: 1 },
  });
  expect(host.grant(scope.draftKey, null, grant)).toBe(grant);
  expect(client.detach).toHaveBeenCalledTimes(1);
  expect(client.listenerCount('detach')).toBe(0);
});

it.each(['hide', 'obscure', 'blank', 'loading', 'minimized', 'invisible', 'destroyed'])('拒绝非当前网页：%s', async cause => {
  const { host, win, wc, client, scope, bounds } = await setup();
  if (cause === 'hide' || cause === 'obscure') await host.command(scope, { type: cause });
  if (cause === 'blank') await host.command(scope, { ...bounds, id: (await host.command(scope, { type: 'new' })).activeId });
  if (cause === 'loading') wc.isLoadingMainFrame.mockReturnValue(true);
  if (cause === 'minimized') win.isMinimized.mockReturnValue(true);
  if (cause === 'invisible') win.isVisible.mockReturnValue(false);
  if (cause === 'destroyed') wc.close();
  await expect(host.captureFullPage()).rejects.toThrow(/网页|页面/);
  expect(client.attach).not.toHaveBeenCalled();
});

it.each([[480, 12001], [1600, 3201], [3300, 500], [0, 1], [1, NaN]])('在截图前拒绝超出原生像素限制或无效的 %s × %s', async (width, height) => {
  const { host, client } = await setup();
  client.sendCommand.mockResolvedValueOnce({ cssContentSize: { width, height } });
  await expect(host.captureFullPage()).rejects.toThrow(/尺寸|像素/);
  expect(client.sendCommand).toHaveBeenCalledTimes(1);
  expect(client.detach).toHaveBeenCalledTimes(1);
});

it.each(['owned', 'tools', 'attachError'])('调试器不可用时不接管、不释放：%s', async cause => {
  const { host, wc, client } = await setup();
  if (cause === 'owned') client.attach();
  if (cause === 'tools') wc.isDevToolsOpened.mockReturnValue(true);
  if (cause === 'attachError') client.attach.mockImplementationOnce(() => { throw Error('sensitive error'); });
  client.attach.mockClear();
  await expect(host.captureFullPage()).rejects.toThrow(/调试/);
  if (cause !== 'attachError') expect(client.attach).not.toHaveBeenCalled();
  expect(client.sendCommand).not.toHaveBeenCalled();
  expect(client.detach).not.toHaveBeenCalled();
});

it('读取布局的同时调试器被接管，不向新会话发送截图指令', async () => {
  const { host, client } = await setup();
  client.sendCommand.mockImplementationOnce(async () => {
    client.emit('detach');
    return { cssContentSize: { width: 480, height: 3200 } };
  });
  await expect(host.captureFullPage()).rejects.toThrow(/调试|网页/);
  expect(client.sendCommand).toHaveBeenCalledTimes(1);
  expect(client.detach).not.toHaveBeenCalled();
});

it('网页加载状态变化及时取消尚未返回的协议调用', async () => {
  const { host, client, wc } = await setup();
  client.sendCommand.mockImplementationOnce(() => new Promise(() => {}));
  const pending = host.captureFullPage();
  wc.emit('did-start-navigation', { isMainFrame: true, url: wc.getURL() });
  await expect(pending).rejects.toThrow(/网页/);
  expect(client.sendCommand).toHaveBeenCalledTimes(1);
  expect(client.detach).toHaveBeenCalledTimes(1);
});

it('协议调用失败释放连接并隐藏原始错误，用户可再次截图', async () => {
  const { host, client } = await setup();
  client.sendCommand.mockRejectedValueOnce(new Error('sensitive error'));
  await expect(host.captureFullPage()).rejects.toThrow(/无法截取当前网页/);
  expect(client.detach).toHaveBeenCalledTimes(1);
  await expect(host.captureFullPage()).resolves.toBeTruthy();
});

it.each(['reselect', 'navigation', 'suspend', 'destroy', 'detach'])('截图途中发生 %s 时废弃像素，不误断开新调试器', async cause => {
  const { host, client, wc, scope, id, bounds } = await setup();
  client.sendCommand.mockResolvedValueOnce({ cssContentSize: { width: 480, height: 3200 } }).mockImplementationOnce(async () => {
    if (cause === 'reselect') {
      await host.command(scope, { type: 'new' });
      await host.command(scope, { type: 'select', id });
      await host.command(scope, bounds);
    }
    if (cause === 'navigation') wc.emit('did-start-navigation', { isMainFrame: true, url: wc.getURL() });
    if (cause === 'suspend') host.suspend();
    if (cause === 'destroy') wc.close();
    if (cause === 'detach') client.emit('detach');
    return png();
  });
  await expect(host.captureFullPage()).rejects.toThrow(/网页|页面|调试/);
  expect(decode).not.toHaveBeenCalled();
  expect(client.detach).toHaveBeenCalledTimes(cause === 'detach' ? 0 : 1);
  expect(client.listenerCount('detach')).toBe(0);
});

it('超时后释放调试器并忽略迟到的布局结果，可再次截图', async () => {
  vi.useFakeTimers();
  const { host, client } = await setup();
  let finish!: (value: unknown) => void;
  client.sendCommand.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = expect(host.captureFullPage()).rejects.toThrow(/超时/);
  await expect(host.captureFullPage()).rejects.toThrow(/正在|调试/);
  await vi.advanceTimersByTimeAsync(20000);
  await first;
  finish({ cssContentSize: { width: 480, height: 3200 } });
  await vi.advanceTimersByTimeAsync(0);
  expect(client.sendCommand).toHaveBeenCalledTimes(1);
  expect(client.detach).toHaveBeenCalledTimes(1);
  await expect(host.captureFullPage()).resolves.toBeTruthy();
});

it.each([png(2000, 16001), png(100, 30001), png(8193, 100), { data: 'invalid' }, { data: png().data.slice(0, 32) }])('解码前校验实际 PNG 边界', async result => {
  const { host, client } = await setup();
  client.sendCommand.mockResolvedValueOnce({ cssContentSize: { width: 480, height: 3200 } }).mockResolvedValueOnce(result);
  await expect(host.captureFullPage()).rejects.toThrow(/截图|尺寸|像素/);
  expect(decode).not.toHaveBeenCalled();
  expect(client.detach).toHaveBeenCalledTimes(1);
});

it('无法解码的 PNG 不进入预览', async () => {
  const { host, client } = await setup();
  decode.mockReturnValueOnce({ isEmpty: () => true });
  await expect(host.captureFullPage()).rejects.toThrow(/截图/);
  expect(client.detach).toHaveBeenCalledTimes(1);
});
