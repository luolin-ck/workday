import {captureLimits} from '../../shared/screenshots';

/** Premultiplied BGRA as returned by nativeImage.toBitmap on macOS. */
export type Frame={width:number;height:number;data:Buffer};
export const SCROLL_LIMITS={
 frameSide:captureLimits.width,framePixels:12_000_000,frames:100,
 pixels:captureLimits.pixels,height:captureLimits.height,
} as const;

// Keep a second, coarser fingerprint of the interior for light hover tints
// and inset scroll thumbs. Preserve the original pixels in the output.
// A partially transparent capture isn't reliable evidence of screen content.
function fingerprints({width,height,data}:Frame){
 const rows=new Int32Array(height),interior=new Int32Array(height);
 const edge=Math.min(24,Math.floor(width/10));
 const inset=Math.min(48,Math.floor(width/6));
 // macOS is little-endian: BGRA occupies one 0xAARRGGBB word. Accumulate
 // alpha with AND so the hot loop needs one read per pixel and no branches.
 const aligned=data.byteOffset%4?Buffer.from(data):data;
 const pixels=new Uint32Array(aligned.buffer,aligned.byteOffset,width*height);
 let opaque=-1,offset=0;
 for(let y=0;y<height;y++){
  let hash=0x811c9dc5|0,coarse=hash;
  const end=offset+width;
  for(;offset<end-inset;offset++){
   const pixel=pixels[offset];
   opaque&=pixel;
   hash=Math.imul(hash^(pixel&0xf8f8f8),0x01000193);
   coarse=Math.imul(coarse^(pixel&0xe0e0e0),0x01000193);
  }
  for(;offset<end-edge;offset++){
   const pixel=pixels[offset];
   opaque&=pixel;
   hash=Math.imul(hash^(pixel&0xf8f8f8),0x01000193);
  }
  for(;offset<end;offset++)opaque&=pixels[offset];
  if((opaque>>>24)!==255)return;
  rows[y]=hash;
  interior[y]=coarse;
 }
 return {rows,interior,bands:edgeBands(pixels,width,height)};
}

// A hover, caret or floating control can invalidate entire scanlines. Retain
// just the direction of strong horizontal contrast at 128 positions per row.
// These compact signatures follow letter shapes even when their colors change.
function edgeBands(pixels:Uint32Array,width:number,height:number){
 const bands=Array.from({length:8},()=>new Int32Array(height));
 const perBand=16; // Two bits per edge fill a 32-bit word.
 const samples=bands.length*perBand,contrast=40*4;
 const positions=Array.from({length:samples+1},(_,i)=>Math.floor(i*(width-1)/samples));
 const light=(p:number)=>(p&255)+2*((p>>>8)&255)+((p>>>16)&255);
 for(let y=0;y<height;y++){
  const start=y*width;
  let last=light(pixels[start]),i=0;
  for(const band of bands){
   let edges=0;
   for(let k=0;k<perBand;k++){
    const value=light(pixels[start+positions[++i]]),delta=value-last;
    edges=(edges<<2)|(delta>contrast?1:delta< -contrast?2:0);
    last=value;
   }
   band[y]=edges;
  }
 }
 return bands;
}

// Match short vertical runs instead of individual scanlines. A single row of
// text is often shared by many labels. Cap occurrences so stripes and blank
// pages cannot turn this into an all-pairs search.
const anchorHeight=5;
function anchor(rows:Int32Array,y:number){
 let h=rows[y];
 for(let i=1;i<anchorHeight;i++)h=Math.imul(h^rows[y+i],0x01000193);
 return h;
}
function displacement(previous:Int32Array,current:Int32Array,overlap:number){
 const height=current.length;
 let top=0,bottom=height;
 while(top<bottom&&previous[top]===current[top])top++;
 if(top===bottom)return 'same';
 while(previous[bottom-1]===current[bottom-1])bottom--;
 // Shared whitespace around a line may be part of the overlap. Only decide
 // where fixed bars end once we have a proposed displacement to compare.
 const maxStep=height-overlap;
 if(maxStep<1)return;
 const positions=new Map<number,number[]>();
 for(let y=top;y+anchorHeight<=bottom;y++){
  // Look for an edge in the first three rows and include two more rows
  // to distinguish similar glyphs before assigning a vote.
  if(previous[y]===previous[y+1]&&previous[y]===previous[y+2])continue;
  const key=anchor(previous,y),bucket=positions.get(key);
  if(!bucket)positions.set(key,[y]);
  else if(bucket.length<=6)bucket.push(y);
 }
 const votes=new Float64Array(2*maxStep+1);
 for(let y=top;y+anchorHeight<=bottom;y++){
  const key=anchor(current,y);
  if(key===anchor(previous,y))continue;
  const bucket=positions.get(key);
  if(!bucket||bucket.length>6)continue;
  for(const old of bucket){
   const delta=old-y;
   // The total weight of one new anchor never exceeds one vote.
   if(Math.abs(delta)<=maxStep)votes[maxStep+delta]+=1/bucket.length;
  }
 }
 let step=0,best=0,runnerUp=0;
 for(let i=0;i<votes.length;i++){
  if(votes[i]>best){runnerUp=best;best=votes[i];step=i-maxStep;}
  else runnerUp=Math.max(runnerUp,votes[i]);
 }
 // A negative winner means a reverse scroll. Ambiguous repeated lines have
 // no safe seam, even if the background of the two views is a perfect match.
 if(step<=0||best<6||runnerUp>=best*.8)return;
 return step;
}

function align(previous:Int32Array,current:Int32Array,minMatch=.97){
 const height=current.length,overlap=Math.max(10,Math.ceil(height*.16));
 const step=displacement(previous,current,overlap);
 if(step===undefined||step==='same')return step;
 // Ignore fixed edges, including changing status text outside a stationary
 // strip. Stop trimming at the first row that demonstrably moved.
 let top=0,bottom=height;
 for(let y=0;y<height-step;y++){
  const aligned=previous[y+step]===current[y];
  if(aligned&&previous[y]!==current[y])break;
  if(!aligned&&previous[y]===current[y])top=y+1;
 }
 for(let y=height-1;y>=step;y--){
  const aligned=previous[y]===current[y-step];
  if(aligned&&previous[y]!==current[y])break;
  if(!aligned&&previous[y]===current[y])bottom=y;
 }
 if(bottom-top-step<overlap)return;

 // Verify against the entire moving area. Neither stationary chrome nor
 // matching empty space can compensate for unrelated text. Cut in the middle
 // of the longest matching run to avoid a shadow at either fixed boundary.
 let changed=0,matched=0,run=0,longest=0,seam=0;
 for(let y=top;y<bottom-step;y++){
  const aligned=previous[y+step]===current[y];
  if(previous[y]!==current[y]||previous[y+step]!==current[y+step]){
   changed++;
   if(aligned)matched++;
  }
  run=aligned?run+1:0;
  if(run>longest){longest=run;seam=y-Math.floor(run/2);}
 }
 // Even a few unmatched scanlines can be the only difference between two
 // numbered rows. An uncertain frame must not replace the last good one.
 if(matched<4||matched<changed*minMatch||longest<4)return;
 return {step,seam};
}

// Keep the strict whole-row match for sparse numbers and repeated lines.
// A less exact match needs independent agreement across the document.
function alignBands(previous:Int32Array[],current:Int32Array[]){
 const seams:number[]=[];
 let step=0;
 for(let i=0;i<current.length;i++){
  const match=align(previous[i],current[i],.75);
  if(!match||match==='same')continue;
  if(step&&step!==match.step)return;
  step=match.step;
  seams.push(match.seam);
 }
 if(step&&seams.length<3)return;

 // Verify the proposed shift across all the ink, including bands that did
 // not vote. A scrolling widget cannot speak for an unrelated document.
 // A zero shift allows a highlight to vanish when moving to Done.
 let ink=0,matched=0,support=0;
 for(let i=0;i<current.length;i++){
  const a=previous[i],b=current[i];
  let hits=0;
  for(let y=0;y<b.length-step;y++){
   if(!a[y+step]&&!b[y])continue;
   ink++;
   if(a[y+step]===b[y])hits++;
  }
  if(hits>=12)support++;
  matched+=hits;
 }
 const required=step ? .6 : .8;
 if(support<3||matched<ink*required)return;
 if(!step)return 'same';
 seams.sort((a,b)=>a-b);
 return {step,seam:seams[Math.floor(seams.length/2)]};
}

export class ScrollStitcher{
 private readonly pieces:Buffer[]=[];
 private last?:{width:number;rows:Int32Array;interior:Int32Array;bands:Int32Array[]};
 private totalHeight=0;
 private accepted=0;
 get height(){return this.totalHeight;}
 get count(){return this.accepted;}

 add(frame:Frame):'first'|'appended'|'same'|'mismatch'|'limit'{
  const {width,height,data}=frame,limits=SCROLL_LIMITS;
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0)return 'mismatch';
  if(width>limits.frameSide||height>limits.frameSide||width*height>limits.framePixels||this.accepted>=limits.frames)return 'limit';
  if(!Buffer.isBuffer(data)||data.length!==width*height*4)return 'mismatch';
  if(this.last&&(width!==this.last.width||height!==this.last.rows.length))return 'mismatch';
  const marks=fingerprints(frame);
  if(!marks)return 'mismatch';
  const first=!this.last;
  let seam=0,added=height;
  if(this.last){
   const shift=align(this.last.rows,marks.rows)??align(this.last.interior,marks.interior)
    ??alignBands(this.last.bands,marks.bands);
   if(!shift)return 'mismatch';
   if(shift==='same')return 'same';
   added=shift.step;seam=shift.seam;
   if(this.height+added>limits.height||(this.height+added)*width>limits.pixels)return 'limit';
   // The optimal seam may move above the previous one. Trim across pieces
   // rather than repeatedly rebuilding or retaining all previous bitmaps.
   let remove=(height-seam-added)*width*4;
   while(remove>0){
    const tail=this.pieces.pop()!;
    if(remove<tail.length)this.pieces.push(Buffer.from(tail.subarray(0,tail.length-remove)));
    remove-=tail.length;
   }
  }
  this.pieces.push(Buffer.from(data.subarray(seam*width*4)));
  this.last={width,...marks};
  this.totalHeight+=added;
  this.accepted++;
  return first?'first':'appended';
 }

 // Read from the existing strips directly. Rebuilding a full-resolution
 // 32 MP image for every thumbnail would block incoming scroll samples.
 thumbnail(maxWidth:number,maxHeight:number):Frame{
  if(!this.last)throw new Error('尚无可用的截图');
  const w=this.last.width,h=this.height,scale=Math.min(1,maxWidth/w,maxHeight/h);
  const width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale));
  const data=Buffer.alloc(width*height*4);
  let index=0,base=0;
  for(let y=0;y<height;y++){
   const row=Math.floor((y+.5)*h/height)*w*4;
   while(row>=base+this.pieces[index].length)base+=this.pieces[index++].length;
   const piece=this.pieces[index];
   for(let x=0;x<width;x++){
    const offset=row-base+Math.floor((x+.5)*w/width)*4;
    data.writeUInt32LE(piece.readUInt32LE(offset),(y*width+x)*4);
   }
  }
  return {width,height,data};
 }

 finish():Frame{
  if(!this.last)throw new Error('尚无可用的截图');
  return {width:this.last.width,height:this.height,data:Buffer.concat(this.pieces)};
 }
}
