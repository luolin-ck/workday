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
