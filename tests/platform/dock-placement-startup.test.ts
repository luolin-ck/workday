import {afterEach, expect, it, vi} from 'vitest';

const {app, observeDockPlacement} = vi.hoisted(() => ({
 app: {
  isPackaged: false, setName: vi.fn(), setPath: vi.fn(), on: vi.fn(), once: vi.fn(), quit: vi.fn(), setActivationPolicy: vi.fn(),
  requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
  getAppPath: vi.fn(),
  getPath: vi.fn((name: string) => { if (name === 'home') return '/fixture/home'; throw Error('Stop before opening personal data'); })
 },
 observeDockPlacement: vi.fn(() => () => {})
}));
vi.mock('electron', () => ({app, ipcMain: {on: vi.fn()}, protocol: {registerSchemesAsPrivileged: vi.fn()}, dialog: {showErrorBox: vi.fn()}}));
vi.mock('../../src/main/service', () => ({AppService: class {}}));
vi.mock('../../src/main/platform/dock-placement', () => ({observeDockPlacement}));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.resetModules(); });

const bundle = '/Applications/WorkDay.app';
it.each([
 {entry: 'installed app', appPath: bundle + '/Contents/Resources/app', data: undefined, expected: true},
 {entry: 'development entry', appPath: '/project/WorkDay', data: undefined, expected: false},
 {entry: 'isolated fixture', appPath: bundle + '/Contents/Resources/app', data: '/tmp/fixture', expected: false},
])('selects Dock observation at the $entry main entry with executable Electron', async ({appPath, data, expected}) => {
 app.getAppPath.mockReturnValue(appPath);
 vi.spyOn(console, 'error').mockImplementation(() => {});
 vi.stubGlobal('process', Object.create(process, {platform: {value: 'darwin'}, execPath: {value: bundle + '/Contents/MacOS/Electron'}, env: {value: {...process.env, WORKDAY_DATA_DIR: data}}}));
 await import('../../src/main/index');
 await vi.waitFor(() => expect(app.getPath).toHaveBeenCalledWith('userData'));
 if (expected) expect(observeDockPlacement).toHaveBeenCalledExactlyOnceWith('/fixture/home', bundle, expect.any(Function));
 else expect(observeDockPlacement).not.toHaveBeenCalled();
});
