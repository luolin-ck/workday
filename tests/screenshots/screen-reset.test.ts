import {afterEach,expect,it,vi} from 'vitest';
import {installedScreenRepair} from '../../src/main/screenshots/screen-reset';
const {execFile,refresh,installed}=vi.hoisted(()=>({execFile:vi.fn(),refresh:vi.fn(),installed:vi.fn()}));
vi.mock('node:child_process',()=>({execFile}));
vi.mock('../../src/main/updates/swap',()=>({refreshInstalledRegistration:refresh,installedBundle:installed}));

const bundle='/Applications/WorkDay.app',appPath=bundle+'/Contents/Resources/app';
afterEach(()=>vi.resetAllMocks());

it('never exposes repair to isolated builds or an unverified drag target',()=>{
 expect(installedScreenRepair(appPath,bundle)).toBeUndefined();
 installed.mockReturnValue(bundle);
 expect(installedScreenRepair(appPath,'/tmp/WorkDay.app')).toBeUndefined();
 expect(installedScreenRepair(appPath,undefined)).toBeUndefined();
 expect(execFile).not.toHaveBeenCalled();
 expect(refresh).not.toHaveBeenCalled();
});

it('uses only a per-app ScreenCapture reset and never escalates to a global reset on failure',async()=>{
 installed.mockReturnValue(bundle);
 execFile.mockImplementation((_file,_args,_opts,done)=>done(Error('failed')));
 const repair=installedScreenRepair(appPath,bundle)!;
 expect(installed).toHaveBeenCalledExactlyOnceWith(appPath);
 await repair.refresh();
 expect(refresh).toHaveBeenCalledExactlyOnceWith(bundle);
 expect(execFile).not.toHaveBeenCalled();
 await expect(repair.reset()).rejects.toThrow('failed');
 expect(execFile).toHaveBeenCalledExactlyOnceWith('/usr/bin/tccutil',['reset','ScreenCapture','local.workday.desktop'],
   {timeout:5000},expect.any(Function));
});
