import { nativeImage, screen, type BrowserWindow, type NativeImage, type WebContents } from 'electron';
import { captureLimits as limits } from '../../shared/screenshots';
import { AppError, requireThat } from '../validation';
import { fits, pngSize } from './geometry';

const TIMEOUT_MS = 15_000;
const MAX_BASE64 = 4 * Math.ceil(limits.bytes / 3);

function decodePage(data: unknown) {
  const invalid = '网页截图无效或过大，请缩小网页或分段截图';
  requireThat(typeof data === 'string' && data.length <= MAX_BASE64, invalid);
  const bytes = Buffer.from(data, 'base64');
  requireThat(bytes.length >= 33, invalid); // Complete PNG signature and IHDR chunk.
  // Recheck the actual pixels before Chromium allocates a decoded bitmap (e.g. after changing displays).
  try {
    pngSize(bytes);
  } catch {
    throw new AppError('SCREENSHOT', invalid);
  }
  const image = nativeImage.createFromBuffer(bytes);
  requireThat(!image.isEmpty(), invalid);
  return image;
}

// Only the user-selected guest is attached. No port, page script, scroll or device emulation is needed.
export async function capturePageImage(
  wc: WebContents, win: BrowserWindow, signal: AbortSignal, check: () => void,
): Promise<NativeImage> {
  const client = wc.debugger;
  const busy = '此网页正在调试或暂时无法连接，请稍后重试';
  requireThat(!client.isAttached() && !wc.isDevToolsOpened(), busy);
  try {
    client.attach();
  } catch {
    throw new AppError('SCREENSHOT', busy);
  }

  let detached = false;
  let interrupt!: (error: AppError) => void;
  const stopped = new Promise<never>((_, reject) => { interrupt = reject; });
  const cancel = () => interrupt(new AppError('SCREENSHOT', '网页已变化，已取消截图'));
  const onDetach = () => { detached = true; cancel(); };
  const checkSession = () => {
    check();
    requireThat(!detached, '网页调试连接已断开，请重新截图');
  };
  const timer = setTimeout(() => interrupt(new AppError('SCREENSHOT', '网页截图超时，请稍后重试')), TIMEOUT_MS);
  client.once('detach', onDetach);
  signal.addEventListener('abort', cancel);
  try {
    const metrics = await Promise.race([client.sendCommand('Page.getLayoutMetrics'), stopped]);
    checkSession();
    // CDP reports cssContentSize in CSS pixels. Viewport.clip uses DIP, and PNG uses display pixels.
    const zoom = wc.getZoomFactor();
    const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor;
    const width = Math.ceil(metrics?.cssContentSize?.width * zoom);
    const height = Math.ceil(metrics?.cssContentSize?.height * zoom);
    requireThat(fits({ width: Math.ceil(width * scale), height: Math.ceil(height * scale) }),
      `网页尺寸无效或超限（宽 ${limits.width}、高 ${limits.height}、总计 ${limits.pixels / 10000} 万像素），请缩小网页或分段截图`);
    const result = await Promise.race([client.sendCommand('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    }), stopped]);
    checkSession();
    return decodePage(result?.data);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('SCREENSHOT', '无法截取当前网页，请重新加载后重试');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    client.off('detach', onDetach);
    try {
      if (!detached && client.isAttached()) client.detach();
    } catch { /* WebContents may already have been destroyed. */ }
  }
}
