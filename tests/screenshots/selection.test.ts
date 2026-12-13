import {describe, expect, it} from 'vitest';
import {adjustRect, pixelRect, placeTools, type Handle} from '../../src/renderer/screenshots/selection';

const bounds = {width:660,height:620};
const rect = {x:160,y:100,width:300,height:240};

describe('editing a screenshot selection',()=>{
  it.each([
    ['n',160,80,300,260], ['ne',160,80,310,260],
    ['e',160,100,310,240], ['se',160,100,310,220],
    ['s',160,100,300,220], ['sw',170,100,290,220],
    ['w',170,100,290,240], ['nw',170,80,290,260],
    ['move',170,80,300,240]
  ] as const)('rounds movement and keeps the opposite sides fixed for %s',(handle,x,y,width,height)=>{
    expect(adjustRect(rect,handle,9.8,-20.1,bounds)).toEqual({x,y,width,height});
  });

  it('clamps the whole selection when dragging across a screen edge',()=>{
    expect(adjustRect(rect,'move',1000,-1000,bounds)).toEqual({...rect,x:360,y:0});
    expect(adjustRect(rect,'move',-1000,1000,bounds)).toEqual({...rect,x:0,y:380});
  });

  it('stops at the 8 pixel minimum without flipping handles',()=>{
    expect(adjustRect(rect,'nw',1000,1000,bounds)).toEqual({x:452,y:332,width:8,height:8});
    expect(adjustRect(rect,'se',-1000,-1000,bounds)).toEqual({...rect,width:8,height:8});
  });

  it('keeps every resize within the display even at the edges',()=>{
    const handles:Handle[]=['n','ne','e','se','s','sw','w','nw'];
    for (const handle of handles) {
      const next=adjustRect(rect,handle,handle.includes('w')?-900:900,handle.includes('n')?-900:900,bounds);
      expect(next.x).toBe(handle.includes('w')?0:160);
      expect(next.y).toBe(handle.includes('n')?0:100);
      expect(next.x+next.width).toBe(handle.includes('e')?660:460);
      expect(next.y+next.height).toBe(handle.includes('s')?620:340);
    }
  });
});

describe('screenshot tools',()=>{
  const bar={width:380,height:44};
  it('right-aligns below the selection with a ten pixel gap',()=>{
    expect(placeTools(rect,bar,bounds)).toEqual({left:80,top:350,above:false});
  });
  it('flips above a low selection, and keeps the left edge visible',()=>{
    expect(placeTools({...rect,x:0,y:360},bar,bounds)).toEqual({left:8,top:306,above:true});
  });
  it('falls back inside a full-screen selection without clipping the right edge',()=>{
    expect(placeTools({x:0,y:0,...bounds},bar,bounds)).toEqual({left:272,top:566,above:true});
  });
  it('fits at the bottom boundary and directs the palette upward',()=>{
    expect(placeTools({...rect,y:310},bar,bounds)).toEqual({left:80,top:560,above:true});
  });
});

describe('mapping selections to bitmap pixels',()=>{
  it('retains the full resolution of a Retina capture',()=>{
    expect(pixelRect(rect,bounds,{width:1320,height:1240})).toEqual({x:320,y:200,width:600,height:480});
  });
  it('rounds both edges independently at fractional and unequal scales',()=>{
    const image={width:825,height:930};
    const left=pixelRect({x:1,y:1,width:9,height:9},bounds,image);
    const rest=pixelRect({x:10,y:10,width:650,height:610},bounds,image);
    expect(left).toEqual({x:1,y:2,width:12,height:13});
    expect(left.x+left.width).toBe(rest.x);
    expect(left.y+left.height).toBe(rest.y);
    expect(rest.x+rest.width).toBe(image.width);
    expect(rest.y+rest.height).toBe(image.height);
  });
});
