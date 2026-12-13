import {captureLimits} from '../../shared/screenshots';

/** Premultiplied BGRA as returned by nativeImage.toBitmap on macOS. */
export type Frame={width:number;height:number;data:Buffer};
export const SCROLL_LIMITS={
 frameSide:captureLimits.width,framePixels:12_000_000,frames:100,
 pixels:captureLimits.pixels,height:captureLimits.height,
} as const;

// Hash each row once, discarding the least significant color bits. Do not
// compare the narrow scroll thumb at the right edge, but preserve it in output.
// A partially transparent capture isn't reliable evidence of screen content.
function fingerprints({width,height,data}:Frame){
 const rows=new Int32Array(height);
 const edge=Math.min(24,Math.floor(width/10));
 // macOS is little-endian: BGRA occupies one 0xAARRGGBB word. Accumulate
 // alpha with AND so the hot loop needs one read per pixel and no branches.
 const aligned=data.byteOffset%4?Buffer.from(data):data;
 const pixels=new Uint32Array(aligned.buffer,aligned.byteOffset,width*height);
 let opaque=-1,offset=0;
 for(let y=0;y<height;y++){
  let hash=0x811c9dc5|0;
  const end=offset+width;
  for(;offset<end-edge;offset++){
   const pixel=pixels[offset];
   opaque&=pixel;
   hash=Math.imul(hash^(pixel&0xf8f8f8),0x01000193);
  }
  for(;offset<end;offset++)opaque&=pixels[offset];
  if((opaque>>>24)!==255)return;
  rows[y]=hash;
 }
 return rows;
}

// Match short vertical runs instead of individual scanlines. A single row of
// text is often shared by many labels. Cap occurrences so stripes and blank
// pages cannot turn this into an all-pairs search.
function anchor(rows:Int32Array,y:number){
 return Math.imul(Math.imul(rows[y],31)^rows[y+1],31)^rows[y+2];
}
function align(previous:Int32Array,current:Int32Array){
 const height=current.length;
 let top=0,bottom=height;
 while(top<bottom&&previous[top]===current[top])top++;
 if(top===bottom)return 'same';
 while(previous[bottom-1]===current[bottom-1])bottom--;
 const overlap=Math.max(10,Math.ceil(height*.16));
 const maxStep=bottom-top-overlap;
 if(maxStep<1)return;
 const positions=new Map<number,number[]>();
 for(let y=top;y+2<bottom;y++){
  if(previous[y]===previous[y+1]&&previous[y]===previous[y+2])continue;
  const key=anchor(previous,y),bucket=positions.get(key);
  if(!bucket)positions.set(key,[y]);
  else if(bucket.length<=6)bucket.push(y);
 }
 const votes=new Float64Array(2*maxStep+1);
 for(let y=top;y+2<bottom;y++){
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
 if(step<=0||best<4||runnerUp>=best*.8)return;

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
 if(matched<4||matched<changed*.9||longest<4)return;
 return {step,seam};
}

export class ScrollStitcher{
 private readonly pieces:Buffer[]=[];
 private last?:{width:number;rows:Int32Array};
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
  const rows=fingerprints(frame);
  if(!rows)return 'mismatch';
  const first=!this.last;
  let seam=0,added=height;
  if(this.last){
   const shift=align(this.last.rows,rows);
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
  this.last={width,rows};
  this.totalHeight+=added;
  this.accepted++;
  return first?'first':'appended';
 }

 finish():Frame{
  if(!this.last)throw new Error('尚无可用的截图');
  return {width:this.last.width,height:this.height,data:Buffer.concat(this.pieces)};
 }
}
