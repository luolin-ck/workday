import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {paintMarks,type Mark,type Tool} from '../../src/renderer/screenshots/markup';

class Path {
  rect=vi.fn();ellipse=vi.fn();arc=vi.fn();moveTo=vi.fn();lineTo=vi.fn();closePath=vi.fn();
  quadraticCurveTo=vi.fn();
}
class BufferCanvas {
  context={drawImage:vi.fn()};
  constructor(readonly width:number,readonly height:number){}
  getContext(){return this.context;}
}
beforeEach(()=>{
  vi.stubGlobal('Path2D',Path);
  vi.stubGlobal('OffscreenCanvas',BufferCanvas);
});
afterEach(()=>vi.unstubAllGlobals());

function canvas(){
  const ctx={
    canvas:{width:180,height:120},getTransform:()=>({a:2,d:1.5,e:0,f:0}),resetTransform:vi.fn(),
    save:vi.fn(),restore:vi.fn(),translate:vi.fn(),rotate:vi.fn(),stroke:vi.fn(),fill:vi.fn(),
    fillText:vi.fn(),drawImage:vi.fn(),imageSmoothingEnabled:true,font:'',textAlign:'',textBaseline:'',
  };
  return {ctx,paint:(...marks:Mark[])=>paintMarks(ctx as unknown as CanvasRenderingContext2D,marks)};
}
const mark=(tool:Tool):Mark=>({tool,color:'#ff3211',size:3,points:[{x:50,y:42},{x:20,y:2}]});

it('draws reverse-drag outlines in logical units even on high-density canvases',()=>{
  const {paint,ctx}=canvas();
  paint(mark('rect'),mark('ellipse'));
  expect(ctx.stroke.mock.calls[0][0].rect).toHaveBeenCalledWith(20,2,30,40);
  expect(ctx.stroke.mock.calls[1][0].ellipse).toHaveBeenCalledWith(35,22,15,20,0,0,Math.PI*2);
  expect(ctx).toMatchObject({strokeStyle:'#ff3211',lineWidth:3,lineCap:'round',lineJoin:'round'});
  expect(ctx.restore).toHaveBeenCalledTimes(ctx.save.mock.calls.length);
});
it('orients the arrow toward the pointer and bounds a short arrowhead by the shaft length',()=>{
  const {paint,ctx}=canvas();
  paint({...mark('arrow'),points:[{x:1,y:2},{x:1,y:0}]});
  expect(ctx.translate).toHaveBeenCalledWith(1,0);
  expect(ctx.rotate.mock.calls[0][0]).toBeCloseTo(-Math.PI/2);
  const path=ctx.fill.mock.calls[0][0];
  expect(path.moveTo).toHaveBeenCalledWith(0,0);
  for(const [x] of path.lineTo.mock.calls) expect(x).toBeGreaterThanOrEqual(-2);
});
it('preserves single pen dots and the endpoint of a smooth stroke',()=>{
  const {paint,ctx}=canvas();
  paint({...mark('pen'),points:[{x:3,y:4}]},{...mark('pen'),points:[{x:1,y:3},{x:4,y:6},{x:5,y:9}]});
  expect(ctx.fill.mock.calls[0][0].arc).toHaveBeenCalledWith(3,4,1.5,0,Math.PI*2);
  const path=ctx.stroke.mock.calls[0][0];
  expect(path.moveTo).toHaveBeenCalledWith(1,3);
  expect(path.lineTo).toHaveBeenLastCalledWith(5,9);
});
it('places multiline Chinese text from its top left, preserving empty lines',()=>{
  const {paint,ctx}=canvas();
  paint({...mark('text'),text:'第一行\r\n\n第三行'});
  expect(ctx).toMatchObject({fillStyle:'#ff3211',textAlign:'left',textBaseline:'top'});
  expect(ctx.font).toContain('21px');
  expect(ctx.fillText).toHaveBeenCalledWith('第一行',50,42);
  expect(ctx.fillText).toHaveBeenCalledWith('第三行',50,98);
});
it('pixelates a clipped physical rectangle with an unsmoothed enlargement',()=>{
  const {paint,ctx}=canvas();
  paint({...mark('mosaic'),points:[{x:111,y:54.5},{x:5.25,y:-4}]});
  expect(ctx.resetTransform).toHaveBeenCalled();
  const source:BufferCanvas=ctx.drawImage.mock.calls[0][0];
  expect(source.width).toBeLessThan(17);
  expect(source.height).toBeLessThan(9);
  expect(source.context.drawImage).toHaveBeenCalledWith(ctx.canvas,10,0,170,82,0,0,source.width,source.height);
  expect(ctx.imageSmoothingEnabled).toBe(false);
  expect(ctx.drawImage).toHaveBeenCalledWith(source,10,0,170,82);
});
it('ignores empty, degenerate, out-of-bounds and nonfinite marks',()=>{
  const {paint,ctx}=canvas();
  paint({...mark('pen'),points:[]},{...mark('ellipse'),size:NaN},
    {...mark('arrow'),points:[{x:0,y:0},{x:0,y:0}]},{...mark('rect'),points:[{x:0,y:0},{x:NaN,y:1}]},
    {...mark('mosaic'),points:[{x:-10,y:10},{x:-2,y:40}]},{...mark('text'),text:''});
  for(const fn of [ctx.stroke,ctx.fill,ctx.drawImage,ctx.fillText])expect(fn).not.toHaveBeenCalled();
});
it('restores caller drawing state even when painting fails',()=>{
  const {paint,ctx}=canvas();
  ctx.drawImage.mockImplementation(()=>{throw Error('lost');});
  expect(()=>paint(mark('mosaic'))).toThrow('lost');
  expect(ctx.restore).toHaveBeenCalledTimes(ctx.save.mock.calls.length);
});
