import {describe,expect,it,vi} from 'vitest';
import {registerRegionShortcut} from '../../src/main/screenshots/global-shortcut';

function fixture(){
 const trigger=vi.fn();
 const shortcuts={register:vi.fn((_key:string,_action:()=>void)=>true),unregister:vi.fn()};
 return {shortcuts,trigger};
}

describe('region screenshot accelerator',()=>{
 it('binds only Command+Shift+A on macOS and releases its own binding on disposal',()=>{
  const {shortcuts,trigger}=fixture();
  const hotkey=registerRegionShortcut(shortcuts,trigger,'darwin',undefined);
  expect(shortcuts.register).toHaveBeenCalledTimes(1);
  expect(hotkey.ensure()).toBe('global');
  expect(shortcuts.register).toHaveBeenCalledExactlyOnceWith('Command+Shift+A',expect.any(Function));
  expect(trigger).not.toHaveBeenCalled();
  const callback=shortcuts.register.mock.calls[0][1];
  callback();
  expect(trigger).toHaveBeenCalledTimes(1);
  hotkey.dispose();
  hotkey.dispose();
  callback();
  expect(trigger).toHaveBeenCalledTimes(1);
  expect(shortcuts.unregister).toHaveBeenCalledExactlyOnceWith('Command+Shift+A');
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
