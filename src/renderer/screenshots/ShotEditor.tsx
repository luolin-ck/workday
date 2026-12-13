import {useEffect,useLayoutEffect,useRef,useState,type PointerEvent} from 'react';
import {captureLimits,type ShotAction,type ShotRect} from '../../shared/screenshots';
import {adjustRect,pixelRect,type Handle} from './selection';
import {paintMarks,type Mark,type Point,type Tool} from './markup';
import {defaultInk,ShotTools} from './ShotTools';

const bounds=()=>({width:innerWidth,height:innerHeight});
const handles:Handle[]=['nw','n','ne','e','se','s','sw','w'];
function position(event:PointerEvent):Point{
 return {x:Math.min(innerWidth,Math.max(0,Math.round(event.clientX))),y:Math.min(innerHeight,Math.max(0,Math.round(event.clientY)))};
}
function rectangle(a:Point,b:Point):ShotRect{
 return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)};
}
type Frame=HTMLImageElement;
function crop(rect:ShotRect,frame:Frame){
 return pixelRect(rect,bounds(),{width:frame.naturalWidth,height:frame.naturalHeight});
}
// Composite at the source resolution. Keep mark coordinates tied to screen content during adjustments.
function render(canvas:HTMLCanvasElement,frame:Frame,rect:ShotRect,marks:Mark[]){
 const {x,y,width,height}=crop(rect,frame);
 if(canvas.width!==width)canvas.width=width;
 if(canvas.height!==height)canvas.height=height;
 const ctx=canvas.getContext('2d');
 if(!ctx||!width||!height)throw Error('截图区域过小，请重新框选。');
 ctx.resetTransform();
 ctx.drawImage(frame,x,y,width,height,0,0,width,height);
 ctx.scale(width/rect.width,height/rect.height);
 ctx.translate(-rect.x,-rect.y);
 paintMarks(ctx,marks);
}
function Loupe({frame,point}:{frame:Frame;point:Point}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const {x,y}=crop({...point,width:0,height:0},frame);
 const px=Math.min(x,frame.naturalWidth-1),py=Math.min(y,frame.naturalHeight-1);
 const label=useRef<HTMLSpanElement>(null);
 useLayoutEffect(()=>{
  const ctx=canvas.current!.getContext('2d',{willReadFrequently:true});
  if(!ctx)return;
  ctx.clearRect(0,0,19,13);
  ctx.drawImage(frame,px-9,py-6,19,13,0,0,19,13);
  const data=ctx.getImageData(9,6,1,1).data;
  label.current!.textContent='#'+[...data.slice(0,3)].map(n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();
 },[frame,px,py]);
 return <div className="shot-loupe" aria-hidden="true" style={{
  left:point.x+172>innerWidth?point.x-162:point.x+20,
  top:point.y+158>innerHeight?point.y-148:point.y+20}}>
   <div><canvas width="19" height="13" ref={canvas}/></div>
   <div><span>{px}, {py}</span><span ref={label}/></div>
 </div>;
}

type Drag={id:number;start:Point}&({kind:'new'}|{kind:'adjust';base:ShotRect;handle:Handle}|{kind:'draw';mark:Mark});
type Props={frame:string;scroll:boolean;message:string;busy:boolean;act:(a:ShotAction)=>void};
export function ShotEditor({frame:src,scroll,message,busy,act}:Props){
 const [frame,setFrame]=useState<Frame>();
 const [area,setArea]=useState<ShotRect>();
 const [cursor,setCursor]=useState<Point>();
 const [hint,setHint]=useState('');
 const [tool,setTool]=useState<Tool|null>(null);
 const [color,setColor]=useState(defaultInk);
 const [size,setSize]=useState(2);
 const [marks,setMarks]=useState<Mark[]>([]);
 const [redo,setRedo]=useState<Mark[]>([]);
 const [drawing,setDrawing]=useState<Mark>();
 const [typing,setTyping]=useState<Mark>();
 const [changing,setChanging]=useState(false);
 const [encoding,setEncoding]=useState(false);
 const drag=useRef<Drag|null>(null);
 const canvas=useRef<HTMLCanvasElement>(null);
 const locked=busy||encoding;
 const reset=()=>{
  setArea(undefined);setMarks([]);setRedo([]);setTyping(undefined);setTool(null);setHint('');
 };
 const add=(mark:Mark)=>{setMarks(prev=>[...prev,mark]);setRedo([]);};
 const undo=()=>{if(marks.length){setRedo([...redo,marks[marks.length-1]]);setMarks(marks.slice(0,-1));}};
 const restore=()=>{if(redo.length){setMarks([...marks,redo[redo.length-1]]);setRedo(redo.slice(0,-1));}};
 function commitText(){
  if(typing?.text?.trim())add(typing);
  setTyping(undefined);
 }
 useLayoutEffect(()=>{
  if(!frame||!canvas.current||!area||(!marks.length&&!drawing))return;
  render(canvas.current,frame,area,drawing?[...marks,drawing]:marks);
 },[area,frame,marks,drawing]);
 async function send(target:'copy'|'save'){
  if(!area||!frame||locked||drag.current)return;
  setEncoding(true);
  try{
   const result=document.createElement('canvas');
   render(result,frame,area,typing?.text?.trim()?[...marks,typing]:marks);
   const blob=await new Promise<Blob|null>(resolve=>result.toBlob(resolve,'image/png'));
   if(!blob||blob.size>captureLimits.bytes)throw Error('图片过大，请缩小选区。');
   const png=new Uint8Array(await blob.arrayBuffer());
   act({type:'export',target,png});
  }catch(e){setHint(e instanceof Error?e.message:'截图失败，请重试。');}
  finally{setEncoding(false);}
 }
 useEffect(()=>{
  function key(e:KeyboardEvent){
   if(e.isComposing||e.defaultPrevented||e.repeat||e.altKey||locked||e.target instanceof HTMLTextAreaElement)return;
   if(e.key==='Enter'&&!(e.target instanceof HTMLButtonElement)){e.preventDefault();void send('copy');return;}
   if(!(e.ctrlKey||e.metaKey))return;
   switch(e.key.toLowerCase()){
    case 'z':e.preventDefault();if(e.shiftKey)restore();else undo();break;
    case 's':case 'c':e.preventDefault();void send(e.key.toLowerCase()==='s'?'save':'copy');break;
    case 'a':e.preventDefault();if(!area)setArea({x:0,y:0,...bounds()});break;
   }
  }
  document.addEventListener('keydown',key);
  return ()=>document.removeEventListener('keydown',key);
 });
 function begin(event:PointerEvent<HTMLDivElement>){
  if(!frame||locked||event.button!==0||drag.current)return;
  if(document.activeElement instanceof HTMLButtonElement)document.activeElement.blur();
  if(typing){commitText();return;}
  const start=position(event),id=event.pointerId;
  const handle=(event.target as HTMLElement).dataset.handle as Handle|undefined;
  setHint('');
  if(area&&handle==='move'&&tool){
   const mark={tool,color,size,points:[start]};
   if(tool==='text'){event.preventDefault();setTyping(mark);return;}
   drag.current={kind:'draw',start,id,mark};setDrawing(mark);
  }else if(area&&handle){
   drag.current={kind:'adjust',start,id,handle,base:area};
   setChanging(true);
  }else{
   if(marks.length){setHint('如需重新框选，请先右键取消选区');return;}
   reset();setChanging(true);drag.current={kind:'new',start,id};
  }
  event.currentTarget.setPointerCapture(id);
 }
 function motion(event:PointerEvent<HTMLDivElement>,final=false){
  const point=position(event),d=drag.current;
  if(!d){if(!area)setCursor(point);return;}
  if(d.id!==event.pointerId)return;
  if(d.kind==='draw'){
   const {mark}=d;
   const points=mark.tool==='pen'?[...mark.points,point]:[d.start,point];
   d.mark={...mark,points};
   if(final){
    if(mark.tool==='pen'||point.x!==d.start.x||point.y!==d.start.y)add(d.mark);
    setDrawing(undefined);
   }else setDrawing(d.mark);
  }else{
   const next=d.kind==='new'?rectangle(d.start,point):adjustRect(d.base,d.handle,point.x-d.start.x,point.y-d.start.y,bounds());
   setArea(next);setCursor(point);
   if(final){
    setChanging(false);
    if(next.width<8||next.height<8){reset();setHint('拖动鼠标框选截图区域');}
    else if(scroll)act({type:'scroll',rect:next});
   }
  }
  if(final)drag.current=null;
 }
 const dim=area&&frame?crop(area,frame):null;
 const loupe=cursor&&frame&&(!area||changing&&drag.current?.kind==='new');
 const note=hint||(!changing&&message);
 return <div className={frame?'shot-select':'shot-loading'} aria-label="框选截图区域" onPointerDown={begin}
  onPointerMove={event=>motion(event)} onPointerUp={event=>motion(event,true)}
  onLostPointerCapture={()=>{if(drag.current){drag.current=null;setChanging(false);setDrawing(undefined);}}}
  onDoubleClick={event=>{
   // Pointer capture retargets the click to the overlay after a move gesture.
   if(area&&!tool&&event.clientX>area.x&&event.clientX<area.x+area.width&&
     event.clientY>area.y&&event.clientY<area.y+area.height)void send('copy');
  }}
  onContextMenu={event=>{event.preventDefault();if(area&&!drag.current)reset();else act({type:'cancel'});}}>
  <img className="shot-frame" src={src} draggable={false} alt="" onLoad={e=>setFrame(e.currentTarget)}
   onError={()=>setHint('读取屏幕画面失败，请按 Esc 退出并重试')}/>
  {!area&&<div className="shot-shade"/>}
  {area&&dim&&<>
   <div className="shot-outline" data-handle="move" style={{left:area.x,top:area.y,width:area.width,height:area.height,cursor:tool==='text'?'text':tool?'crosshair':'move'}}>
    {(marks.length>0||drawing)&&<canvas ref={canvas}/>}
    {handles.map(handle=><b key={handle} data-handle={handle} className="shot-handle" style={{
     left:handle.includes('w')?'0':handle.includes('e')?'100%':'50%',
     top:handle.includes('n')?'0':handle.includes('s')?'100%':'50%',cursor:handle+'-resize'}}/>)}
   </div>
   <span className="shot-size" style={{left:Math.max(5,Math.min(area.x,innerWidth-134)),top:area.y>=34?area.y-31:area.y+7}}>{dim.width} × {dim.height}</span>
   {typing&&<textarea aria-label="截图文字" className="shot-text" autoFocus rows={Math.min(10,(typing.text??'').split('\n').length)} wrap="off"
     style={{left:typing.points[0].x-2,top:typing.points[0].y-2,width:Math.min(420,area.x+area.width-typing.points[0].x+4),
      maxHeight:area.y+area.height-typing.points[0].y+6,fontSize:typing.size*3+12,color:typing.color}}
     onChange={e=>setTyping({...typing,text:e.target.value})} onBlur={commitText}
     onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>{
      if(e.nativeEvent.isComposing)return;
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setTyping(undefined);}
      if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();e.stopPropagation();commitText();}
     }}/>}
   {!changing&&!drawing&&<ShotTools area={area} tool={tool} size={size} color={color} onColor={setColor} onSize={setSize}
    onTool={setTool} busy={locked} canUndo={!!marks.length} canRedo={!!redo.length} undo={undo} redo={restore}
    save={()=>void send('save')} copy={()=>void send('copy')} cancel={()=>act({type:'cancel'})}
    scroll={()=>act({type:'scroll',rect:area})}/>}
  </>}
  {loupe&&<Loupe point={cursor} frame={frame}/>}
  {(note||(!area&&!changing))&&<div className="shot-instruction" role="status">
   {note||(scroll?'框选滚动区域，避开固定侧栏':'拖动鼠标框选截图区域')}<kbd>Esc</kbd>取消
  </div>}
 </div>;
}
