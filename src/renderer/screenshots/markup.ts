export type Point={x:number;y:number};
export type Tool='rect'|'ellipse'|'arrow'|'pen'|'text'|'mosaic';
export type Mark={tool:Tool;color:string;size:number;points:Point[];text?:string};

// Work in physical pixels for both passes. A cropped Retina image can have
// slightly different horizontal and vertical scales from rounding its edges.
function mosaic(ctx:CanvasRenderingContext2D,start:Point,end:Point,size:number){
  const {a,d,e,f}=ctx.getTransform();
  if(!(a>0&&d>0))return;
  const x=Math.max(0,Math.floor(Math.min(start.x,end.x)*a+e));
  const y=Math.max(0,Math.floor(Math.min(start.y,end.y)*d+f));
  const w=Math.min(ctx.canvas.width,Math.ceil(Math.max(start.x,end.x)*a+e))-x;
  const h=Math.min(ctx.canvas.height,Math.ceil(Math.max(start.y,end.y)*d+f))-y;
  if(w<=0||h<=0)return;
  const block=Math.max(8,size*4);
  const small=new OffscreenCanvas(Math.ceil(w/(a*block)),Math.ceil(h/(d*block)));
  const sample=small.getContext('2d');
  if(!sample)throw Error('马赛克绘制失败，请重试。');
  sample.imageSmoothingQuality='high';
  sample.drawImage(ctx.canvas,x,y,w,h,0,0,small.width,small.height);
  ctx.resetTransform();
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(small,x,y,w,h);
}

function paint(ctx:CanvasRenderingContext2D,{tool,color,size,points,text}:Mark){
  const start=points[0],end=points[points.length-1];
  const dx=end.x-start.x,dy=end.y-start.y;
  if(tool==='mosaic'){
    if(dx&&dy)mosaic(ctx,start,end,size);
    return;
  }
  ctx.fillStyle=ctx.strokeStyle=color;
  ctx.lineCap=ctx.lineJoin='round';
  ctx.lineWidth=size;
  if(tool==='text'){
    if(!text)return;
    const fontSize=size*3+12;
    ctx.font=`500 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.textBaseline='top';
    ctx.textAlign='left';
    const lineHeight=Math.round(fontSize*1.35);
    text.split(/\r\n?|\n/).forEach((line,i)=>ctx.fillText(line,start.x,start.y+i*lineHeight));
    return;
  }

  // Path2D leaves the caller's current path intact, unlike beginPath().
  const path=new Path2D();
  if(tool==='pen'){
    if(points.length===1){
      path.arc(start.x,start.y,size/2,0,Math.PI*2);
      ctx.fill(path);
      return;
    }
    path.moveTo(start.x,start.y);
    for(let i=1;i<points.length-1;i++){
      const p=points[i],next=points[i+1];
      path.quadraticCurveTo(p.x,p.y,(p.x+next.x)/2,(p.y+next.y)/2);
    }
    path.lineTo(end.x,end.y);
  }else if(tool==='arrow'){
    const length=Math.hypot(dx,dy);
    if(!length)return;
    const head=Math.min(length*.55,8+size*4),shaft=Math.min(head*.2,size*.65);
    ctx.translate(end.x,end.y);
    ctx.rotate(Math.atan2(dy,dx));
    path.moveTo(0,0);
    path.lineTo(-head,head*.42);
    path.lineTo(-head*.8,shaft);
    path.lineTo(-length,shaft*.35);
    path.lineTo(-length,-shaft*.35);
    path.lineTo(-head*.8,-shaft);
    path.lineTo(-head,-head*.42);
    path.closePath();
    ctx.fill(path);
    return;
  }else{
    if(!dx||!dy)return;
    const w=Math.abs(dx),h=Math.abs(dy);
    if(tool==='rect')path.rect(Math.min(start.x,end.x),Math.min(start.y,end.y),w,h);
    else path.ellipse(start.x+dx/2,start.y+dy/2,w/2,h/2,0,0,Math.PI*2);
  }
  ctx.stroke(path);
}

export function paintMarks(ctx:CanvasRenderingContext2D,marks:readonly Mark[]):void{
  for(const mark of marks){
    if(!mark.points.length||!Number.isFinite(mark.size)||mark.size<=0||
      mark.points.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))continue;
    ctx.save();
    try{paint(ctx,mark);}finally{ctx.restore();}
  }
}
