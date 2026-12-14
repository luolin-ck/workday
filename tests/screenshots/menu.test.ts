import {expect,it} from 'vitest';
import {shotShortcut} from '../../src/renderer/screenshots/shortcut';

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
