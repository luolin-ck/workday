import {describe,expect,it} from 'vitest';
import {ScrollStitcher,type Frame} from '../../src/main/screenshots/stitch';

function image(width:number,height:number,offset=0):Frame{
 const data=Buffer.alloc(width*height*4,255);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const n=Math.imul((y+offset+1)*157+x,0x9e3779b1);
  data.writeUInt32LE((n>>>8)+0xff000000,4*(y*width+x));
 }
 return {width,height,data};
}
function block(frame:Frame,x:number,y:number,w:number,h:number,value:number){
 for(let row=Math.max(0,y);row<Math.min(frame.height,y+h);row++){
  for(let col=x;col<Math.min(frame.width,x+w);col++){
   frame.data.fill(value,4*(row*frame.width+col),4*(row*frame.width+col)+3);
  }
 }
}
// Rasterized row numbers within otherwise identical table rows.
const digits=[
 [7,5,5,5,7],[2,6,2,2,7],[7,1,7,4,7],[7,1,7,1,7],[5,5,7,1,1],
 [7,4,7,1,7],[7,4,7,5,7],[7,1,2,2,2],[7,5,7,5,7],[7,5,7,1,7],
];
function page(offset:number,height=352,options:{bar?:boolean;repeat?:boolean;faint?:boolean;sparse?:boolean}={}):Frame{
 const width=268,frame={width,height,data:Buffer.alloc(width*height*4,255)};
 const line=options.sparse?97:22;
 for(let i=0;i*line-offset<height;i++){
  const y=43+i*line-offset;
  const num=String(options.repeat?111:i+100);
  for(let c=0;c<num.length;c++){
   const glyph=digits[Number(num[c])];
   glyph.forEach((mask,r)=>{
    for(let x=0;x<3;x++)if(mask&(4>>x))block(frame,18+c*9+x*2,y+r*2,2,2,options.faint?23:22);
   });
  }
  if(!options.sparse){
   block(frame,58,y+2,102,5,98);block(frame,197,y,42,11,224);
   block(frame,8,y+15,width-16,1,236);
  }
 }
 block(frame,0,0,width,35,45);block(frame,89,14,89,7,222);
 block(frame,0,height-27,width,27,166);block(frame,22,height-18,72,6,36);
 if(options.bar)block(frame,width-10,41+Math.floor(offset/3),8,56,115);
 return frame;
}

// A document with unique lines. The browser repaints glyphs and highlights
// whichever paragraph happens to be under the stationary pointer.
function documentFrame(offset:number,hover=false):Frame{
 const width=480,height=360,frame={width,height,data:Buffer.alloc(width*height*4,255)};
 if(hover)block(frame,0,126,width,80,209);
 for(let y=0;y<height;y++){
  const row=y+offset;
  if(row%24>=16)continue;
  for(let x=12;x<width-24;x+=5){
   let n=Math.imul((row>>1)*157+x,0x9e3779b1);
   n=Math.imul(n^(n>>>16),0x85ebca6b);
   if(n>>>30===0)block(frame,x,y,3,1,hover?36:30);
  }
 }
 return frame;
}

describe('manual downward scroll capture',()=>{
 it('follows the text through a browser repaint, hover and an inset floating control',()=>{
  const s=new ScrollStitcher();
  s.add(documentFrame(0));
  for(const offset of [7,56,178,391,405]){
   const f=documentFrame(offset,offset%2===1);
   block(f,362,80+offset%40,32,70,80);
   expect(s.add(f)).toBe('appended');
   expect(s.height).toBe(360+offset);
  }
  const result=s.finish(),reference=[0,360,720].map(y=>documentFrame(y));
  const ink=(data:Buffer,line:number)=>data.subarray(line*480*4,(line*480+330)*4).map(v=>v<128?0:255);
  for(let y=0;y<result.height;y++){
   const row=reference[Math.floor(y/360)];
   expect(Buffer.compare(ink(result.data,y),ink(row.data,y%360))).toBe(0);
  }
 });
 it('recognizes the same position when moving to Done removes a paragraph highlight',()=>{
  const s=new ScrollStitcher();
  s.add(documentFrame(0));
  const highlighted=documentFrame(137,true);
  block(highlighted,42,148,330,32,188);
  expect(s.add(highlighted)).toBe('appended');
  expect(s.add(documentFrame(137))).toBe('same');
  expect([s.height,s.count]).toEqual([497,2]);
 });
 it('keeps the last good text on pointer changes, a reverse scroll or a lost overlap',()=>{
  const s=new ScrollStitcher();
  s.add(documentFrame(0));
  expect(s.add(documentFrame(0,true))).toBe('same');
  expect(s.add(documentFrame(83,true))).toBe('appended');
  expect(s.add(documentFrame(19))).toBe('mismatch');
  expect(s.add(documentFrame(410))).toBe('mismatch');
  expect(s.add(documentFrame(132))).toBe('appended');
  expect([s.height,s.count]).toEqual([492,3]);
 });
 it('does not report the same position when unchanged columns hide loss of overlap in the text',()=>{
  const s=new ScrollStitcher(),a=image(288,324),b=image(288,324,400);
  for(let y=0;y<324;y++)a.data.copy(b.data,y*288*4,y*288*4,(y*288+181)*4);
  s.add(a);
  expect(s.add(b)).toBe('mismatch');
  expect(s.finish().data.equals(a.data)).toBe(true);
 });
 it('does not stitch a moving column when the rest of the document has no overlap',()=>{
  const s=new ScrollStitcher(),column=image(288,324,40),b=image(288,324,400);
  for(let y=0;y<324;y++)column.data.copy(b.data,y*288*4,y*288*4,(y*288+110)*4);
  s.add(image(288,324));
  expect(s.add(b)).toBe('mismatch');
  expect(s.height).toBe(324);
 });
 it('ignores localized painting changes, but never extends a page from a single moving widget',()=>{
  const s=new ScrollStitcher(),first=image(288,324),next=image(288,324,40);
  s.add(first);
  for(let y=100;y<109;y++)next.data[(y*288+120)*4]^=128;
  expect(s.add(next)).toBe('appended');
  expect(s.height).toBe(364);
  const widget=image(288,324,91);
  for(let y=0;y<324;y++)widget.data.copy(next.data,(y*288+70)*4,(y*288+70)*4,(y*288+116)*4);
  expect(s.add(next)).not.toBe('appended');
  expect(s.height).toBe(364);
 });
 it('keeps the first header and last footer once across uneven steps, including repeated row labels',()=>{
  const s=new ScrollStitcher();
  expect([s.count,s.height]).toEqual([0,0]);
  expect(s.add(page(0))).toBe('first');
  for(const step of [44,127,135,251,328])expect(s.add(page(step))).toBe('appended');
  expect([s.count,s.height]).toEqual([6,680]);
  const image=s.finish();
  expect(image.width).toBe(268);
  expect(image.data.equals(page(0,680).data)).toBe(true);
 });
 it('recognizes a scrolling strip on the right and small color variations without growing on idle frames',()=>{
  const s=new ScrollStitcher();
  s.add(page(0));
  expect(s.add(page(0,352,{bar:true}))).toBe('same');
  expect(s.add(page(71,352,{bar:true,faint:true}))).toBe('appended');
  expect(s.add(page(71,352,{bar:true,faint:true}))).toBe('same');
  expect([s.height,s.count]).toEqual([423,2]);
 });
 it('ignores a wide Retina scroll thumb, including on unaligned bitmap slices',()=>{
  const s=new ScrollStitcher(),a=image(288,324),b=image(288,324,112);
  const padded=Buffer.concat([Buffer.alloc(1),b.data]);
  b.data=padded.subarray(1);
  expect(b.data.byteOffset%4).toBe(1);
  block(b,b.width-20,89,18,163,111);
  expect(s.add(a)).toBe('first');
  expect(s.add(b)).toBe('appended');
  expect(s.height).toBe(436);
 });
 it('cannot infer a new downward offset from previous versions of similar-looking table rows',()=>{
  const s=new ScrollStitcher();
  s.add(page(0));
  for(const offset of [22,88,153,246])expect(s.add(page(offset))).toBe('appended');
  for(const offset of [224,202,158,45,0])expect(s.add(page(offset))).toBe('mismatch');
  expect(s.add(page(246))).toBe('same');
  expect(s.finish().data.equals(page(0,598).data)).toBe(true);
 });
 it('stitches sparse ink on white but rejects low-overlap, reversed and unrelated frames without losing progress',()=>{
  const s=new ScrollStitcher();
  s.add(page(0,352,{sparse:true}));
  expect(s.add(page(45,352,{sparse:true}))).toBe('appended');
  expect(s.add(page(0,352,{sparse:true}))).toBe('mismatch');
  expect(s.add(page(321,352,{sparse:true}))).toBe('mismatch');
  expect(s.add(image(268,352))).toBe('mismatch');
  expect(s.add(page(91,352,{sparse:true}))).toBe('appended');
  expect(s.finish().data.equals(page(0,443,{sparse:true}).data)).toBe(true);
 });
 it('counts the white space around a shared text line as overlap, including a half-screen step',()=>{
  const s=new ScrollStitcher();
  s.add(page(0,352,{sparse:true}));
  expect(s.add(page(171,352,{sparse:true}))).toBe('appended');
  expect(s.finish().data.equals(page(0,523,{sparse:true}).data)).toBe(true);
 });
 it('never drops a row by mistaking the next nearly identical number for the previous one',()=>{
  const s=new ScrollStitcher();
  s.add(page(0,352,{sparse:true}));
  // The only visible numbers change from 100,101,102 to 103,104,105.
  // 102 and 103 differ on just two scanlines. No ink actually overlaps.
  expect(s.add(page(216,352,{sparse:true}))).toBe('mismatch');
  expect(s.add(page(150,352,{sparse:true}))).toBe('appended');
  expect(s.finish().data.equals(page(0,502,{sparse:true}).data)).toBe(true);
 });
 it('rejects a common clipped digit without losing alignment on the next half-screen step',()=>{
  const s=new ScrollStitcher();
  s.add(page(72,352,{sparse:true}));
  expect(s.add(page(885,352,{sparse:true}))).toBe('mismatch');
  for(const y of [243,410])expect(s.add(page(y,352,{sparse:true}))).toBe('appended');
  expect(s.finish().data.equals(page(72,690,{sparse:true}).data)).toBe(true);
 });
 it('resolves similar triplets of scanlines using the rest of the line',()=>{
  const s=new ScrollStitcher();
  s.add(page(315));
  expect(s.add(page(480))).toBe('appended');
  expect(s.finish().data.equals(page(315,517).data)).toBe(true);
 });
 it('matches text when hovered rows change tint and the scroll thumb is inset from the edge',()=>{
  function hovered(offset:number) {
   const f=page(offset);
   for(let y=168;y<190;y++)for(let x=0;x<f.width;x++) {
    const i=(y*f.width+x)*4;
    if(f.data[i]===255)f.data.fill(244,i,i+3);
   }
   block(f,f.width-42,80+offset/2,15,80,150);
   return f;
  }
  const s=new ScrollStitcher();
  s.add(hovered(0));
  expect(s.add(hovered(100))).toBe('appended');
  expect(s.add(hovered(100))).toBe('same');
  expect(s.add(hovered(80))).toBe('mismatch');
  expect(s.height).toBe(452);
 });
 it('keeps one header and one footer while their status indicators refresh',()=>{
  const s=new ScrollStitcher(),next=page(100);
  block(next,0,0,12,14,220);
  block(next,0,338,4,10,220);
  s.add(page(0));
  expect(s.add(next)).toBe('appended');
  const want=page(0,452);
  block(want,0,438,4,10,220);
  expect(s.finish().data.equals(want.data)).toBe(true);
 });
 it('does not invent displacement from blank areas or an ambiguous repeating pattern',()=>{
  const blank=page(0);blank.data.fill(255);
  const s=new ScrollStitcher();
  expect(s.add(blank)).toBe('first');
  expect(s.add(blank)).toBe('same');
  expect(s.add(page(154))).toBe('mismatch');
  const repeating=new ScrollStitcher();
  repeating.add(page(0,352,{repeat:true}));
  expect(repeating.add(page(9,352,{repeat:true}))).toBe('mismatch');
  expect(repeating.count).toBe(1);
 });
 it('stitches textured views bit-for-bit, rejects very short overlap and tolerates a one-pixel step',()=>{
  const s=new ScrollStitcher();
  expect(s.add(image(193,211))).toBe('first');
  expect(s.add(image(193,211,1))).toBe('appended');
  expect(s.add(image(193,211,201))).toBe('mismatch');
  expect(s.add(image(193,211,148))).toBe('appended');
  expect(s.finish().data.equals(image(193,359).data)).toBe(true);
 });
 it('rejects corrupt or transparent inputs and changes in bitmap size; finish requires an accepted frame',()=>{
  const s=new ScrollStitcher(),original=image(100,128);
  expect(()=>s.finish()).toThrow();
  expect(s.add({...original,data:Buffer.alloc(5)})).toBe('mismatch');
  expect(s.add({...original,width:-1})).toBe('mismatch');
  expect(s.add({...original,data:Buffer.alloc(original.data.length)})).toBe('mismatch');
  const transparent=image(100,128);
  transparent.data[59]=0;
  expect(s.add(transparent)).toBe('mismatch');
  expect(s.add(original)).toBe('first');
  expect(s.add(image(99,128))).toBe('mismatch');
  expect(s.add(image(100,129))).toBe('mismatch');
  expect(s.finish().data.equals(original.data)).toBe(true);
 });
 it('bounds per-frame dimensions, output height and accepted count, retaining the last good image',()=>{
  const s=new ScrollStitcher(),empty=Buffer.alloc(0);
  expect(s.add({width:8193,height:1,data:empty})).toBe('limit');
  expect(s.add({width:4096,height:4096,data:empty})).toBe('limit');
  for(let i=0;i<100;i++)expect(s.add(image(48,64,i*11))).toBe(i?'appended':'first');
  expect(s.add(image(48,64,1100))).toBe('limit');
  expect(s.finish().data.equals(image(48,1153).data)).toBe(true);
  const tall=new ScrollStitcher();
  for(let i=0;i<5;i++)expect(tall.add(image(48,7200,i*5500))).toBe(i?'appended':'first');
  expect(tall.add(image(48,7200,27500))).toBe('limit');
  expect(tall.height).toBe(29200);
 });
});
