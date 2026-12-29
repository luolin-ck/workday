import {expect,it,vi} from 'vitest';
import type {Display} from 'electron';
import {desktopRegion} from '../../src/main/screenshots/desktop';
import {captureArea} from '../../src/main/screenshots/geometry';

const {sources,displays}=vi.hoisted(()=>({sources:vi.fn(),displays:vi.fn()}));
vi.mock('electron',()=>({
 desktopCapturer:{getSources:sources},screen:{getAllDisplays:displays},
 systemPreferences:{getMediaAccessStatus:()=> 'granted'}
}));

it('crops exactly the same physical pixels as the frozen selection at fractional scale',async()=>{
 const bounds={x:-1300,y:120,width:1300,height:820},workArea={...bounds,y:145,height:756};
 const display={bounds,workArea,size:bounds,id:42,scaleFactor:1.25} as unknown as Display;
 const area={x:-1289,y:146,width:500,height:301};
 const size={width:1625,height:1025},crop=vi.fn(()=>({isEmpty:()=>false}));
 const thumbnail={isEmpty:()=>false,getScaleFactors:()=>[1],getSize:()=>size,crop};
 sources.mockResolvedValue([{display_id:'42',thumbnail}]);
 displays.mockReturnValue([display]);
 const work=captureArea(workArea,bounds,size),selection=captureArea(area,workArea,work);
 await desktopRegion(display,area,true);
 expect(crop).toHaveBeenCalledWith({...selection,x:work.x+selection.x,y:work.y+selection.y});
});
