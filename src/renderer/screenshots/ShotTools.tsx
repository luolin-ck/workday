import {useLayoutEffect,useRef,useState} from 'react';
import type {ShotRect} from '../../shared/screenshots';
import type {Tool} from './markup';
import {placeTools} from './selection';

const glyphs={
 rect:<rect x="3" y="5" width="18" height="14" rx="1.3"/>,
 ellipse:<ellipse cx="12" cy="12" rx="9.4" ry="7.5"/>,
 arrow:<path d="M2.5 21 15 7.5 11 6 22 2l-4 11-1.5-4Z" fill="currentColor" strokeWidth=".7"/>,
 pen:<path d="m5 14 10.5-10.5a2.8 2.8 0 0 1 4 4L9 18l-5.5 1.5L5 14Zm9-9 4 4M11 21h10"/>,
 mosaic:<path fill="currentColor" stroke="none" d="M3 3h6v6H3zm12 0h6v6h-6zM9 9h6v6H9zm-6 6h6v6H3zm12 0h6v6h-6z"/>,
 text:<path d="M4.5 8V4h15v4M12 4v16m-4 0h8" strokeWidth="2"/>,
 undo:<path d="m8 5-5 5 5 5M4 10h9q8 0 8 9"/>,
 redo:<path d="m16 5 5 5-5 5m4-5h-9q-8 0-8 9"/>,
 scroll:<path d="M4 8V3h16v5M4 16v5h16v-5M12 7v10m-4-4 4 4 4-4"/>,
 save:<path d="M12 3v12m-5-5 5 5 5-5M3 14v6h18v-6"/>,
 cancel:<path d="M5.5 5.5 18.5 18.5m0-13-13 13" strokeWidth="2.3"/>,
 copy:<path d="m3.5 12.5 5.5 5.7L21 5.8" strokeWidth="2.6"/>,
};
const tools:[Tool,string][]=[['rect','矩形'],['ellipse','椭圆'],['arrow','箭头'],['pen','画笔'],['mosaic','马赛克'],['text','文字']];
// Annotation ink is exported into the PNG and stays fixed across themes.
const colors=['#ff3b30','#ff9200','#ffcf00','#21be66','#007aff','#9357ef','#16191e','#ffffff'];
export const defaultInk=colors[0];
type Props={
 area:ShotRect;tool:Tool|null;color:string;size:number;busy:boolean;canUndo:boolean;canRedo:boolean;
 onTool:(tool:Tool|null)=>void;onColor:(color:string)=>void;onSize:(size:number)=>void;
 undo:()=>void;redo:()=>void;save:()=>void;copy:()=>void;cancel:()=>void;scroll:()=>void;
};
export function ShotTools(props:Props){
 const {area,tool,size,color,busy,onTool,onColor,onSize}=props;
 const ref=useRef<HTMLDivElement>(null);
 const [bar,setBar]=useState({width:456,height:44});
 useLayoutEffect(()=>{
  const el=ref.current!;
  const measure=()=>setBar({width:el.offsetWidth,height:el.offsetHeight});
  measure();
  const observer=new ResizeObserver(measure);
  observer.observe(el);
  return ()=>observer.disconnect();
 },[]);
 const {left,top,above}=placeTools(area,bar,{width:innerWidth,height:innerHeight});
 const item=(name:keyof typeof glyphs,label:string,click:()=>void,tip=label,disabled=false,pressed?:boolean)=>
  <button type="button" key={name} data-action={name} aria-label={label} aria-pressed={pressed}
   disabled={disabled||busy} onClick={click} data-tip={tip}>
   <svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{glyphs[name]}</svg>
  </button>;
 const index=tools.findIndex(([key])=>key===tool);
 return <div className="shot-tools" data-above={above} style={{left,top}} ref={ref} role="toolbar" aria-label="截图工具栏"
  onPointerDown={e=>{e.stopPropagation();if(!(document.activeElement instanceof HTMLTextAreaElement))e.preventDefault();}} onDoubleClick={e=>e.stopPropagation()}>
  {tools.map(([key,label])=>item(key,label,()=>onTool(tool===key?null:key),label,false,tool===key))}
  <i/>
  {item('undo','撤销',props.undo,'撤销  ⌘Z',!props.canUndo)}
  {item('redo','重做',props.redo,'重做  ⇧⌘Z',!props.canRedo)}
  <i/>
  {item('scroll','滚动截图',props.scroll,props.canUndo?'撤销标注后可滚动截图':'滚动截图',props.canUndo)}
  {item('save','保存 PNG',props.save,'保存  ⌘S')}
  <i/>
  {item('cancel','取消',props.cancel,'取消  Esc')}
  {item('copy','复制',props.copy,'完成并复制  ↩')}
  {tool&&<div className="shot-palette" role="group" aria-label="标注样式" style={{left:Math.max(0,Math.min(index*36-36,bar.width-(tool==='mosaic'?100:316)))}}>
   {[2,4,6].map((n,i)=><button type="button" key={n} aria-label={['细','中','粗'][i]} aria-pressed={size===n} onClick={()=>onSize(n)}>
    <span style={{width:n+3,height:n+3}}/>
   </button>)}
   {tool!=='mosaic'&&<><i/>{colors.map((c,i)=><button type="button" className="shot-swatch" key={c} aria-pressed={color===c}
     aria-label={['红色','橙色','黄色','绿色','蓝色','紫色','黑色','白色'][i]} onClick={()=>onColor(c)}>
    <span style={{backgroundColor:c}}/>
   </button>)}</>}
  </div>}
 </div>;
}
