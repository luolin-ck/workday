import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';
import * as http from '../../src/main/cowork/public-http';
import * as dingTalk from '../../src/main/cowork/dingtalk-document';
import {loginRequired,retryLink} from '../../src/main/cowork/work-question';

const search='workday_web_search',read='workday_web_read';
const page='https://detail.1688.com/offer/10000000001.html',foreign='https://www.example.org/products/2';
const results={url:'https://www.bing.com/search',contentType:'text/xml',text:
 '<rss><channel><item><title>Example listing</title><link>'+page+'</link><description>A snippet</description></item></channel></rss>'};
const body={url:page,contentType:'text/html',text:'<title>Listing</title><main>公开资料中的产品信息及型号，价格与来源以页面为准。'+'显示的是公开的商品详情。'.repeat(15)+'</main>'};
const send=(f:Awaited<ReturnType<typeof fixture>>,text:string)=>
 f.service.call('chat.send',{conversationId:f.chat.id,text,model:f.model,context:emptyContext()});
const names=(f:Awaited<ReturnType<typeof fixture>>)=>f.host.nativeTurns.at(-1)!.tools.map(tool=>tool.name);

it('offers ordinary unassigned chat keyword search and verifies pages without a shared tab, scoped to this request',async()=>{
 const f=await fixture();
 const fetch=vi.spyOn(http,'fetchPublicText').mockResolvedValueOnce(results).mockResolvedValue(body);
 let offered:string[]=[];
 const replies:string[]=[];
 f.response(async turn=>{
  offered=names(f);
  if(offered.includes(search)&&offered.includes(read)){
   replies.push(await turn.onTool(randomUUID(),search,{query:'1688 保温杯'}));
   replies.push(await turn.onTool(randomUUID(),read,{url:foreign}));
   replies.push(await turn.onTool(randomUUID(),read,{url:page}));
  }
  await turn.onDelta('Done');
 });
 await done(f,await send(f,'在1688上找3个保温杯的本地报价，作为示例'));
 expect(offered).toEqual(expect.arrayContaining([search,read]));
 expect(replies[0]).toContain('Example listing');
 expect(JSON.parse(replies[1]).error.code).toBe('SCOPE');
 expect(JSON.parse(replies[2])).toMatchObject({url:page,text:expect.stringContaining('公开资料')});
 expect(fetch).toHaveBeenCalledTimes(2);
 expect(new URL(fetch.mock.calls[0][0]).searchParams.get('q')).toBe('1688 保温杯');
 expect(fetch.mock.calls[1][0]).toBe(page);
 let next='';
 f.response(async turn=>{
  if(names(f).includes(read))next=await turn.onTool(randomUUID(),read,{url:page});
  await turn.onDelta('Done');
 });
 await done(f,await send(f,'你在网上找'));
 expect(next).toContain('SCOPE');
 expect(fetch).toHaveBeenCalledTimes(2);
});

it('does not let a local-only request or a selected task create web access',async()=>{
 const f=await fixture();
 const task=await f.service.call('tasks.save',{date:'2026-12-23',projectId:null,completed:false,title:'调研',notes:'请上网搜产品'});
 const fetch=vi.spyOn(http,'fetchPublicText').mockResolvedValue(results);
 for(const text of ['不要联网搜索，只看本地资料','总结待办']){
  await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text,model:f.model,context:{...emptyContext(),taskIds:[task.id]}}));
  expect(names(f)).not.toContain(search);
 }
 expect(fetch).not.toHaveBeenCalled();
});

it('automatically opens a verified result and resumes the same login tab with page controls enabled',async()=>{
 const f=await fixture();
 const fetch=vi.spyOn(http,'fetchPublicText').mockResolvedValueOnce(results).mockRejectedValue(new http.PublicPageRestricted());
 const readLink=vi.fn(async (ctx:{tabId?:string},url:string)=>{
  if(!ctx.tabId)throw loginRequired('confirmed-tab');
  return {text:'confirmed rendered text'};
 });
 f.service.browserHost={bindTab:()=>({available:()=>true,acquire:vi.fn()}),grant:()=>null,release:vi.fn(),execute:vi.fn(),readLink};
 let consent='',denied='',linkBeforeRead=false;
 f.response(async turn=>{
  if(names(f).includes(search)){
   await turn.onTool(randomUUID(),search,{query:'公开报价'});
   linkBeforeRead=names(f).includes('workday_read_link');
   const reply=await turn.onTool(randomUUID(),read,{url:page});
   denied=await turn.onTool(randomUUID(),'workday_read_link',{url:foreign});
   if(JSON.parse(reply).needsBrowser)consent=await turn.onTool(randomUUID(),'workday_read_link',{url:page});
  }
  await turn.onDelta('Done');
 });
 const sent=await send(f,'上网查公开报价');
 const work=()=>f.service.call('work.list',{conversationId:f.chat.id}).then(rows=>rows[0]);
 await vi.waitFor(async()=>expect((await work())?.question?.kind).toBe('browser_login'),{timeout:3500});
 const first=await work();
 await f.service.call('work.answer',{id:first.id,questionId:first.question!.id,answer:retryLink});
 await done(f,sent);
 expect(linkBeforeRead).toBe(false);
 expect(denied).toContain('SCOPE');
 expect(consent).toContain('confirmed rendered text');
 expect(readLink.mock.calls.map(([ctx,url])=>[ctx.tabId,url])).toEqual([[undefined,page],['confirmed-tab',page]]);
 expect(fetch).toHaveBeenCalledTimes(2);
});

it('honors the browser host scope check for searches without a link to read',async()=>{
 const f=await fixture();
 const fetch=vi.spyOn(http,'fetchPublicText').mockResolvedValue(results);
 const canSearch=vi.fn(async()=>false);
 f.service.browserHost={grant:()=>null,release:vi.fn(),execute:vi.fn(),readLink:vi.fn(),canSearch};
 let offered:string[]=[];
 f.response(async turn=>{
  offered=names(f);
  if(offered.includes(search))await turn.onTool(randomUUID(),search,{query:'公开资料'});
  await turn.onDelta('Done');
 });
 await done(f,await send(f,'整理参考资料'));
 expect(offered).toContain(search);
 expect(offered).not.toContain('workday_read_link');
 expect(canSearch).toHaveBeenCalledTimes(1);
 expect(fetch).not.toHaveBeenCalled();
});

it('keeps the selected DingTalk document and public results separate within the same chat turn',async()=>{
 const f=await fixture();
 const doc='https://alidocs.dingtalk.com/i/nodes/selected';
 const task=await f.service.call('tasks.save',{date:'2026-12-24',projectId:null,completed:false,title:'Reference',notes:doc});
 const fetch=vi.spyOn(http,'fetchPublicText').mockResolvedValueOnce(results).mockResolvedValueOnce(body);
 const reader=vi.spyOn(dingTalk,'readDingTalkDocument').mockResolvedValue({url:doc,title:'Fixture',content:'Local material',nextCursor:null});
 const replies:string[]=[];
 f.response(async turn=>{
  const call=(name:string,args:Record<string,string>)=>turn.onTool(randomUUID(),name,args);
  replies.push(await call('workday_dingtalk_read',{url:doc}));
  replies.push(await call(search,{query:'公开价格'}));
  replies.push(await call(read,{url:doc}));
  replies.push(await call('workday_dingtalk_read',{url:'https://alidocs.dingtalk.com/i/nodes/foreign',mode:'blocks'}));
  replies.push(await call(read,{url:page}));
  await turn.onDelta('Done');
 });
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text:'阅读选中待办里的文档，联网搜索公开价格',model:f.model,context:{...emptyContext(),taskIds:[task.id]}}));
 expect(replies[0]).toContain('Local material');
 expect(replies[1]).toContain('Example listing');
 expect(replies.slice(2,4).map(reply=>JSON.parse(reply).error.code)).toEqual(['SCOPE','SCOPE']);
 expect(replies[4]).toContain('公开资料');
 expect(reader).toHaveBeenCalledTimes(1);
 expect(fetch).toHaveBeenCalledTimes(2);
 expect(JSON.stringify(fetch.mock.calls)).not.toMatch(/alidocs|Local material/);
});
