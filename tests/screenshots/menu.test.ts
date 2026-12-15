import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MantineProvider,type MenuProps} from '@mantine/core';
import {expect,it,vi} from 'vitest';
import {ShotMenu} from '../../src/renderer/screenshots/ShotMenu';
import {ShortcutProvider} from '../../src/renderer/shared/ShortcutProvider';
import {shotShortcut} from '../../src/renderer/screenshots/shortcut';

// Render the actual dropdown inline so its items can be checked without Electron.
vi.mock('@mantine/core',async original=>{
 const core=await original<typeof import('@mantine/core')>();
 return {...core,Menu:Object.assign((props:MenuProps)=>createElement(core.Menu,{...props,opened:true,withinPortal:false}),core.Menu)};
});

it('limits the WorkDay menu to Quick Open and the two desktop captures',()=>{
 const menu=createElement(ShotMenu,{onQuickOpen:vi.fn(),children:'WorkDay'});
 const html=renderToStaticMarkup(createElement(MantineProvider,{children:createElement(ShortcutProvider,{children:menu})}));
 const items=html.match(/<button[^>]*role="menuitem"[^>]*>.*?<\/button>/gs);
 expect(items?.map(item=>item.replace(/<[^>]*>/g,''))).toEqual(['快速打开⌘K','区域截图⌥A','滚动截图⌥Q']);
 expect(items?.map(item=>item.match(/aria-keyshortcuts="([^"]+)"/)?.[1])).toEqual(['Meta+K Control+K','Alt+A','Alt+Q']);
 expect(html).not.toContain('应用内截图');
});

const base={key:'a',metaKey:false,ctrlKey:false,shiftKey:false,altKey:true,isComposing:false,repeat:false,defaultPrevented:false};

it('matches Option+A and Option+Q even when macOS emits special characters',()=>{
 expect(shotShortcut(base)).toBe('region');
 expect(shotShortcut({...base,key:'å',code:'KeyA'})).toBe('region');
 expect(shotShortcut({...base,key:'q'})).toBe('scroll');
 expect(shotShortcut({...base,key:'œ',code:'KeyQ'})).toBe('scroll');
});

it('leaves the old shortcut, Select All, IME, autorepeat and other key combinations alone',()=>{
 for(const changed of [{key:'X'},{key:'K'},{metaKey:true},{shiftKey:true},{ctrlKey:true},{isComposing:true},{repeat:true},{altKey:false},{defaultPrevented:true},{metaKey:true,altKey:false}])expect(shotShortcut({...base,...changed})).toBeUndefined();
 for(const key of ['a','l']){
  expect(shotShortcut({...base,key,altKey:false,shiftKey:true,metaKey:true})).toBeUndefined();
  expect(shotShortcut({...base,key,altKey:false,shiftKey:true,ctrlKey:true})).toBeUndefined();
 }
});

it('replaces both Option shortcuts immediately when customized',()=>{
 const bindings={quickOpen:'Command+K',region:'Command+Shift+P',scroll:'Control+Alt+5'};
 expect(shotShortcut({...base,key:'P',metaKey:true,shiftKey:true,altKey:false},bindings)).toBe('region');
 expect(shotShortcut({...base,key:'5',ctrlKey:true},bindings)).toBe('scroll');
 expect(shotShortcut(base,bindings)).toBeUndefined();
 expect(shotShortcut({...base,key:'q'},bindings)).toBeUndefined();
});
