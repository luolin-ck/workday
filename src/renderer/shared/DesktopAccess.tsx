import {Button,SegmentedControl,UnstyledButton} from '@mantine/core';
import {useEffect,useLayoutEffect,useRef,useState,type PointerEvent} from 'react';
import type {DesktopState,WindowCrop,WindowMode,WindowPrompt} from '../../shared/desktop';
import {Icon} from './icons';
import {Modal} from './ui';
import './desktop-access.css';

const labels = {
  select: ['选择应用窗口','选择窗口','请在 macOS 中选择一个窗口。分享内容和操作前，WorkDay 会再次请你确认。'],
  read: ['允许读取窗口内容？','本轮允许','读取控件和文字，最长 5 分钟。分享截图要另行确认。'],
  search: ['确认填写搜索框','填写一次','仅写入当前空白搜索框。不会按回车。'],
  click: ['确认点击控件','点击一次','仅在控件和窗口内容仍然匹配时点击一次。'],
  scroll: ['确认滚动窗口','滚动一次','将临时读取该窗口画面，在本机定位滚动区域。这张画面不会发给模型。'],
  readText: ['识别窗口文字','识别并分享文字','可拖动框选区域。仅把本机识别的文字和位置发给模型，请避开敏感信息。'],
  screenshot: ['确认分享窗口画面','分享这张图','只分享预览中的这一张画面。拖动可框选区域，请避开密码等敏感信息。'],
  reference: ['引用应用窗口','添加到消息','拖动可框选区域。图片会加入当前草稿，发送消息后作为普通附件保存。'],
  permission: ['需要 macOS 辅助功能权限','前往系统设置','请在“隐私与安全性 → 辅助功能”中允许 WorkDay，随后重新发起请求。']
} as const;

function Approval({prompt,id}:{prompt:WindowPrompt;id:string}) {
  const [title,action,note]=labels[prompt.kind];
  const [mode,setMode]=useState<WindowMode>(prompt.guideOnly?'guide':'step');
  const [crop,setCrop]=useState<WindowCrop>();
  const [ready,setReady]=useState(false);
  const [dragging,setDragging]=useState(false);
  const image=useRef<HTMLImageElement>(null);
  const start=useRef<{x:number;y:number}|undefined>(undefined);
  function position(event:PointerEvent<HTMLImageElement>) {
    const el=event.currentTarget,box=el.getBoundingClientRect();
    return {
      x:Math.round(Math.max(0,Math.min(1,(event.clientX-box.left)/box.width))*el.naturalWidth),
      y:Math.round(Math.max(0,Math.min(1,(event.clientY-box.top)/box.height))*el.naturalHeight)
    };
  }
  function move(event:PointerEvent<HTMLImageElement>){
    const a=start.current;if(!a)return;
    const b=position(event);
    setCrop({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)});
  }
  const el=image.current;
  return <Modal title={title} confirmation wide={!!prompt.image} submit={action}
    submitDisabled={!!prompt.image&&(!ready||dragging||!!crop&&(crop.width<8||crop.height<8))}
    onClose={()=>void window.workday.desktop!.respond(id,false)}
    onSubmit={()=>window.workday.desktop!.respond(id,true,crop,prompt.kind==='read'?mode:undefined)}>
    <div className="desktop-approval">
      {prompt.window&&<div>目标窗口　<bdi>{prompt.window}</bdi></div>}
      {prompt.action&&<strong><bdi>{prompt.kind==='click'?'点击「'+prompt.action+'」':prompt.action}</bdi></strong>}
      {prompt.recipient&&<div>接收模型　<bdi>{prompt.recipient}</bdi></div>}
      <div className="desktop-notice">{note}</div>
      {prompt.kind==='read'&&<>
        {!prompt.guideOnly&&<SegmentedControl fullWidth aria-label="窗口操作范围" value={mode}
          data={[{value:'guide',label:'只指引'},{value:'step',label:'逐次确认'},{value:'navigate',label:'允许翻页'}]}
          onChange={v=>setMode(v as WindowMode)}/>}
        <div className="desktop-notice">{mode==='guide'?'仅标出位置，不点击或输入。':
          mode==='navigate'?'本轮可滚动、翻页和展开，定位画面仅在本机处理。填写前另行确认。':'点击、滚动和填写前分别确认。'}</div>
      </>}
      {prompt.image&&<>
        <div className="desktop-frame"><img ref={image} src={prompt.image} draggable={false} alt="待分享的窗口画面"
          onLoad={()=>setReady(true)}
          onPointerDown={e=>{
            if(e.button!==0||!ready)return;
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current=position(e);setDragging(true);move(e);
          }}
          onPointerMove={move}
          onPointerUp={e=>{move(e);start.current=undefined;setDragging(false);}}
          onPointerCancel={()=>{start.current=undefined;setDragging(false);setCrop({x:0,y:0,width:0,height:0});}}
        />
        {crop&&el&&<span style={{left:crop.x/el.naturalWidth*100+'%',top:crop.y/el.naturalHeight*100+'%',
          width:crop.width/el.naturalWidth*100+'%',height:crop.height/el.naturalHeight*100+'%'}}/>}</div>
        {/* Keep the centered image stationary throughout the first drag. */}
        <UnstyledButton className="desktop-reset" disabled={!crop||dragging} onClick={()=>setCrop(undefined)}>恢复完整画面</UnstyledButton>
      </>}
    </div>
  </Modal>;
}

export function DesktopAccess({page,projectId,chatId}:{page:string;projectId:string|null;chatId:string|null}){
  const [state,setState]=useState<DesktopState|null>(null);
  useLayoutEffect(()=>{
    void window.workday.desktop?.setOwner(page==='项目'&&chatId?{conversationId:chatId,projectId}:null);
  },[page,projectId,chatId]);
  useEffect(()=>window.workday.desktop?.subscribe(setState),[]);
  if(!state)return null;
  if(state.prompt)return <Approval key={state.id} id={state.id} prompt={state.prompt}/>;
  return <div className="desktop-activity">
    <Icon name="browser-window" size="md"/>
    <span role="status">{state.status}</span>
    <Button size="compact-xs" variant="subtle" onClick={()=>void window.workday.desktop!.respond(state.id,false)}>停止操作</Button>
  </div>;
}
