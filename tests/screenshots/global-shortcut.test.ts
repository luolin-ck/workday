import {describe,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {openShortcuts,registerRegionShortcut} from '../../src/main/screenshots/global-shortcut';

function fixture(){
 const trigger=vi.fn();
 const shortcuts={register:vi.fn((_key:string,_action:()=>void)=>true),unregister:vi.fn()};
 return {shortcuts,trigger};
}

describe('screenshot accelerator',()=>{
 it('uses the configured key, releasing it only while recording',()=>{
  const {shortcuts,trigger}=fixture();
  const hotkey=registerRegionShortcut(shortcuts,trigger,'darwin',undefined,'Command+Shift+J');
  expect(shortcuts.register).toHaveBeenCalledExactlyOnceWith('Command+Shift+J',expect.any(Function));
  hotkey.recording(true);
  expect(hotkey.ensure()).toBe('local');
  shortcuts.register.mock.calls[0][1]();
  expect(trigger).not.toHaveBeenCalled();
  expect(shortcuts.unregister).toHaveBeenCalledExactlyOnceWith('Command+Shift+J');
  hotkey.recording(false);
  hotkey.recording(false);
  expect(shortcuts.register).toHaveBeenCalledTimes(2);
  shortcuts.register.mock.calls[1][1]();
  expect(trigger).toHaveBeenCalledTimes(1);
  hotkey.dispose();
 });
 it('binds only Option+A on macOS and releases its own binding on disposal',()=>{
  const {shortcuts,trigger}=fixture();
  const hotkey=registerRegionShortcut(shortcuts,trigger,'darwin',undefined);
  expect(shortcuts.register).toHaveBeenCalledTimes(1);
  expect(hotkey.ensure()).toBe('global');
  expect(shortcuts.register).toHaveBeenCalledExactlyOnceWith('Alt+A',expect.any(Function));
  expect(trigger).not.toHaveBeenCalled();
  const callback=shortcuts.register.mock.calls[0][1];
  callback();
  expect(trigger).toHaveBeenCalledTimes(1);
  hotkey.dispose();
  hotkey.dispose();
  callback();
  expect(trigger).toHaveBeenCalledTimes(1);
  expect(shortcuts.unregister).toHaveBeenCalledExactlyOnceWith('Alt+A');
 });

 it.each(['conflict','error'])('reports %s without taking or releasing another app’s accelerator',mode=>{
  const {shortcuts,trigger}=fixture();
  if(mode==='error')shortcuts.register.mockImplementation(()=>{throw Error('blocked')});
  else shortcuts.register.mockReturnValue(false);
  const hotkey=registerRegionShortcut(shortcuts,trigger,'darwin',undefined);
  expect(hotkey.ensure()).toBe('unavailable');
  hotkey.dispose();
  expect(trigger).not.toHaveBeenCalled();
  expect(shortcuts.unregister).not.toHaveBeenCalled();
 });

 it('retries when opening the screenshot menu after another app releases the key',()=>{
  const {shortcuts,trigger}=fixture();
  shortcuts.register.mockReturnValueOnce(false);
  const hotkey=registerRegionShortcut(shortcuts,trigger,'darwin',undefined);
  expect(shortcuts.register).toHaveBeenCalledTimes(1);
  expect(hotkey.ensure()).toBe('global');
  expect(hotkey.ensure()).toBe('global');
  expect(shortcuts.register).toHaveBeenCalledTimes(2);
  shortcuts.register.mock.calls[1][1]();
  expect(trigger).toHaveBeenCalledTimes(1);
  hotkey.dispose();
  expect(hotkey.ensure()).toBe('local');
  expect(shortcuts.register).toHaveBeenCalledTimes(2);
 });

 it.each([['darwin','/tmp/isolated'],['linux',undefined],['win32',undefined]] as const)('does not register a system key in isolated or non-Mac sessions (%s)',(platform,data)=>{
  const {shortcuts,trigger}=fixture();
  const hotkey=registerRegionShortcut(shortcuts,trigger,platform,data);
  expect(hotkey.ensure()).toBe('local');
  hotkey.dispose();
  expect(shortcuts.register).not.toHaveBeenCalled();
  expect(shortcuts.unregister).not.toHaveBeenCalled();
 });
});

describe('local shortcut preferences',()=>{
 const defaults={quickOpen:'Command+K',region:'Alt+A'};
 const custom={quickOpen:'Command+Shift+P',region:'Command+Shift+J'};
 async function temporaryFile(cleanup:(fn:()=>Promise<void>)=>void){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'workday-shortcuts-'));
  cleanup(()=>fs.rm(directory,{recursive:true,force:true}));
  return path.join(directory,'shortcuts.json');
 }
 it('reads legacy custom shortcuts, frees the retired key and only saves active bindings',async({onTestFinished})=>{
  const file=await temporaryFile(onTestFinished);
  const legacy={...custom,scroll:'Command+Shift+G'};
  await fs.writeFile(file,JSON.stringify(legacy));
  const {shortcuts,trigger}=fixture();
  const prefs=await openShortcuts(file,shortcuts,trigger,'darwin',undefined);
  expect(prefs.get()).toEqual({bindings:custom,regionStatus:'global'});
  expect(shortcuts.register).toHaveBeenCalledExactlyOnceWith(custom.region,expect.any(Function));
  expect(await prefs.save(legacy)).toMatchObject({bindings:custom,error:expect.any(String)});
  const next={...custom,region:legacy.scroll};
  expect(await prefs.save(next)).toEqual({bindings:next,regionStatus:'global'});
  expect(JSON.parse(await fs.readFile(file,'utf8'))).toEqual(next);
  prefs.dispose();
 });
 it('persists both bindings, replacing only the screenshot key and never registering in isolation',async({onTestFinished})=>{
  const file=await temporaryFile(onTestFinished);
  const {shortcuts,trigger}=fixture();
  const prefs=await openShortcuts(file,shortcuts,trigger,'darwin',undefined);
  expect(prefs.get()).toEqual({bindings:defaults,regionStatus:'global'});
  expect(await prefs.save(custom)).toEqual({bindings:custom,regionStatus:'global'});
  expect(shortcuts.register.mock.calls.map(([key])=>key)).toEqual([defaults.region,custom.region]);
  expect(shortcuts.unregister).toHaveBeenCalledExactlyOnceWith(defaults.region);
  shortcuts.register.mock.calls[0][1]();
  expect(trigger).not.toHaveBeenCalled();
  shortcuts.register.mock.calls[1][1]();
  expect(trigger).toHaveBeenCalledTimes(1);
  prefs.dispose();
  const isolated=await openShortcuts(file,shortcuts,trigger,'darwin','isolated');
  expect(isolated.get()).toEqual({bindings:custom,regionStatus:'local'});
  expect(await isolated.save(defaults)).toEqual({bindings:defaults,regionStatus:'local'});
  expect(shortcuts.register).toHaveBeenCalledTimes(2);
  isolated.dispose();
 });
 it('keeps the previous binding on an occupied key, duplicate assignment, or failed write',async({onTestFinished})=>{
  const file=await temporaryFile(onTestFinished);
  const {shortcuts,trigger}=fixture();
  const prefs=await openShortcuts(file,shortcuts,trigger,'darwin',undefined);
  shortcuts.register.mockImplementation(key=>key!==custom.region);
  expect(await prefs.save(custom)).toMatchObject({bindings:defaults,error:expect.any(String)});
  expect(await prefs.save({...custom,region:custom.quickOpen})).toMatchObject({bindings:defaults,error:expect.any(String)});
  expect(shortcuts.unregister).not.toHaveBeenCalled();
  await fs.mkdir(file);
  shortcuts.register.mockReturnValue(true);
  expect(await prefs.save(custom)).toMatchObject({bindings:defaults,error:expect.any(String)});
  expect(shortcuts.unregister).toHaveBeenCalledExactlyOnceWith(custom.region);
  shortcuts.register.mock.calls[0][1]();
  expect(trigger).toHaveBeenCalledTimes(1);
  prefs.dispose();
 });
 it('falls back safely on damaged preferences and allows repairing them',async({onTestFinished})=>{
  const file=await temporaryFile(onTestFinished);
  await fs.writeFile(file,'{"region":"Space"}');
  const {shortcuts,trigger}=fixture();
  const prefs=await openShortcuts(file,shortcuts,trigger,'darwin',undefined);
  expect(prefs.get().bindings).toEqual(defaults);
  expect(await fs.readFile(file,'utf8')).toBe('{"region":"Space"}');
  expect(await prefs.save(custom)).toEqual({bindings:custom,regionStatus:'global'});
  prefs.dispose();
 });
});
