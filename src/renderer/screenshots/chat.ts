import {captureLimits} from '../../shared/screenshots';
import {themeConfig} from '../shared/theme';

const padding=16;

// Only transfer the layout and paint properties used by chat. In particular,
// URL-valued backgrounds, masks and list images stay out.
const chatStyles=`
 display position top right bottom left z-index box-sizing width height min-width min-height max-width max-height
 margin padding border-top border-right border-bottom border-left border-radius border-collapse border-spacing
 overflow-x overflow-y visibility opacity color background-color box-shadow
 font-family font-size font-style font-weight font-variant line-height letter-spacing white-space
 text-align text-indent text-decoration text-overflow text-transform vertical-align word-break overflow-wrap tab-size
 list-style-type list-style-position table-layout flex-direction flex-wrap flex-grow flex-shrink flex-basis
 grid-template-columns grid-template-rows grid-column grid-row gap align-items align-self align-content
 justify-content justify-items justify-self object-fit object-position aspect-ratio transform transform-origin
 fill stroke stroke-width stroke-linecap stroke-linejoin
`.trim().split(/\s+/);

const exclude=[
  '.composer','.chat-scroll-bottom','.chat-jump','.message-actions','[hidden]','[contenteditable]',
  'input','textarea','select','iframe','webview','video','audio','object','embed','source','script','style','link',
].join(',');
function includeNode(node:HTMLElement){
  if(node.nodeType!==1)return node.nodeType===3; // html-to-image also passes text nodes.
  if(node.matches(exclude))return false;
  if(node.localName==='img'){
    return !node.hasAttribute('srcset')&&/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(node.getAttribute('src')??'');
  }
  // The library deep-clones SVG without filtering its descendants.
  return node.localName!=='svg'||!node.querySelector('image,use,foreignObject,script,style');
}

function visibleTranscript(){
  if(typeof document==='undefined')return;
  const candidates=document.querySelectorAll<HTMLElement>('.messages > .messages-content:not(.messages-empty)');
  return Array.from(candidates).find(node=>{
    if(!node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})||!node.querySelector('article.message'))return false;
    const rect=node.getBoundingClientRect();
    return rect.width>0&&rect.height>0;
  });
}

export function canCaptureChat():boolean{return !!visibleTranscript();}

export async function captureChat():Promise<Uint8Array>{
  const content=visibleTranscript();
  if(!content)throw Error('请先打开有消息的对话。');
  const first=content.querySelector('article.message');
  const rect=content.getBoundingClientRect();
  const width=Math.ceil(rect.width)+padding*2;
  const height=Math.max(Math.ceil(rect.height),content.scrollHeight)+padding*2;
  const fits=(scale:number)=>width*scale<=captureLimits.width&&height*scale<=captureLimits.height&&
    width*height*scale*scale<=captureLimits.pixels;
  if(!fits(1))throw Error('对话长截图超出尺寸上限，请从 WorkDay 菜单选择「截图」。');
  if(!content.innerText.trim()&&!content.querySelector('img'))throw Error('当前对话没有可截图的内容。');
  const pixelRatio=window.devicePixelRatio>=2&&fits(2)?2:1;
  const theme=getComputedStyle(content);
  const backgroundColor=theme.getPropertyValue('--surface').trim()||themeConfig.themes[theme.colorScheme==='dark'?'dark':'mono'].palette.surface;
  const requireCurrent=()=>{
    if(visibleTranscript()!==content||content.querySelector('article.message')!==first)throw Error('对话已切换，请重新截图。');
  };
  const fail=():never=>{throw Error('对话长截图生成失败，请重试或从 WorkDay 菜单选择「截图」。');};
  const {toBlob}=await import('html-to-image').catch(fail);
  requireCurrent();
  // Clone the inner flow so the live transcript never has to scroll or resize.
  const png=await toBlob(content,{
    width,height,pixelRatio,backgroundColor,skipAutoScale:true,skipFonts:true,filter:includeNode,
    includeStyleProperties:chatStyles,fetchRequestInit:{signal:AbortSignal.abort(),credentials:'omit'},
    style:{boxSizing:'border-box',padding:padding+'px',maxWidth:'none',maxHeight:'none',overflow:'hidden'},
  }).catch(fail);
  if(!png?.size)throw Error('对话长截图为空，请重试。');
  if(png.size>captureLimits.bytes)throw Error('对话长截图超过 64 MiB，请从 WorkDay 菜单选择「截图」。');
  const bytes=await png.arrayBuffer().catch(fail);
  requireCurrent();
  return new Uint8Array(bytes);
}
