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
 expect(items?.map(item=>item.replace(/<[^>]*>/g,''))).toEqual(['快速打开⌘K','区域截图⌘⇧A','滚动截图⌘⇧L']);
 expect(html).not.toContain('应用内截图');
});

const base={key:'A',metaKey:true,ctrlKey:false,shiftKey:true,altKey:false,isComposing:false,repeat:false,defaultPrevented:false};

it('uses Command+Shift+A for a region and keeps Shift+L for scrolling',()=>{
 expect(shotShortcut(base)).toBe('region');
 expect(shotShortcut({...base,key:'a'})).toBe('region');
 expect(shotShortcut({...base,key:'a',ctrlKey:true,metaKey:false})).toBe('region');
 expect(shotShortcut({...base,key:'l'})).toBe('scroll');
});

it('leaves the old shortcut, Select All, IME, autorepeat and other key combinations alone',()=>{
 for(const changed of [{key:'X'},{key:'K'},{metaKey:false},{shiftKey:false},{ctrlKey:true},{isComposing:true},{repeat:true},{altKey:true},{defaultPrevented:true}])expect(shotShortcut({...base,...changed})).toBeUndefined();
});

it('replaces the screenshot keys immediately, including the old Ctrl fallback',()=>{
 const bindings={quickOpen:'Command+K',region:'Command+Shift+P',scroll:'Control+Alt+5'};
 expect(shotShortcut({...base,key:'P'},bindings)).toBe('region');
 expect(shotShortcut({...base,key:'5',ctrlKey:true,metaKey:false,shiftKey:false,altKey:true},bindings)).toBe('scroll');
 expect(shotShortcut(base,bindings)).toBeUndefined();
 expect(shotShortcut({...base,ctrlKey:true,metaKey:false},bindings)).toBeUndefined();
 expect(shotShortcut({...base,key:'L'},bindings)).toBeUndefined();
});
