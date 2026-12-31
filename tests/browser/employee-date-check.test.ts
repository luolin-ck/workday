import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {fixture} from '../fixtures/chat-service';
import {readEmployeeWeb} from '../../src/main/browser/employee-web';
import {emptyContext,type Message} from '../../src/shared/types';

// Replace only transport. Use the real visible-text parser, role, report writer and isolated SQLite store.
const {fetchPage}=vi.hoisted(()=>({fetchPage:vi.fn()}));
vi.mock('../../src/main/cowork/public-http',async original=>({
 ...await original<typeof import('../../src/main/cowork/public-http')>(),fetchPublicText:fetchPage
}));
const date=(offset:number)=>new Date(Date.UTC(2036,1,14+offset)).toISOString().slice(0,10);
const hidden='2035-12-25';
async function collect(index:number,body:string,title='发布公告'){
 const f=await fixture();
 const project=await f.service.call('projects.save',{name:'测试项目',directory:f.dir,description:''});
 const url='https://updates.example.org/releases/'+index;
 const schedule=await f.service.call('schedules.save',{name:'动态摘录',projectId:project.id,prompt:'查看公告',model:f.model,
  context:emptyContext(),spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'},assistant:{ai:false,page:url}});
 const html='<html><head><title>'+title+'</title></head><body>'+body+'</body></html>';
 fetchPage.mockReset().mockResolvedValueOnce({url,text:html,contentType:'text/html'});
 f.service.readAssistantPage=readEmployeeWeb;
 await f.service.runSchedule(schedule.id,randomUUID());
 await vi.waitFor(()=>expect(f.store.runningSchedule(schedule.id)).toBeUndefined(),{interval:5});
 expect(fetchPage).toHaveBeenCalledOnce();
 expect(fetchPage).toHaveBeenCalledWith(url,expect.any(AbortSignal),'single-page');
 expect(f.host.nativeTurns).toHaveLength(0);
 const run=f.store.scheduleHistory(schedule.id).at(-1)!;
 expect(run.status).toBe('success');
 const answer=f.store.get<Message>('messages',run.delivery!.messageId!)!;
 expect(answer.conversationId).toBe(run.conversationId);
 return {report:answer.content,delivery:run.delivery!,url,title};
}

const layouts=[
 (d:string)=>'<main>发布日期 <time>'+d+'</time></main><script>旧日期 '+hidden+'</script>',
 (d:string)=>'<nav>返回 · 操作指引</nav><table><tr><td>发布日期</td><td>'+d+'</td></tr></table><div hidden>'+hidden+'</div>',
 (d:string)=>'<article><h2>发布日期</h2><b>'+d.slice(0,5)+'</b><span>'+d.slice(5)+'</span></article><aside aria-hidden="true">'+hidden+'</aside>',
 (d:string)=>'<div style="display:none">'+hidden+'</div><section>发布 &amp; 更新</section><div>发布日期 '+d+'</div>',
 (d:string)=>'<header>公告索引</header><iframe src="/other">'+hidden+'</iframe><p>发布日期 '+d+'</p><footer>'+'正文噪声'.repeat(600)+'</footer>',
];
it.each(Array.from({length:20},(_,i)=>({i,day:date(i)})))('persists visible release date $day and exact source, excluding hidden text',async({i,day})=>{
 const body=layouts[i%layouts.length](day);
 const {report,delivery,url,title}=await collect(i,body,'变更记录 '+i);
 expect(delivery.partial).toBe(false);
 const excerpt=report.split('### 网页摘录')[1];
 expect(excerpt).toContain('W1　'+title+' · '+url);
 expect(excerpt).toContain('发布日期');
 expect(excerpt).toContain(day);
 expect(excerpt).not.toContain(hidden);
});

// Two dates remain evidence, never score these cases as automatic date resolution.
it.each([20,21])('retains both conflicting visible claims with their context and source (case %i)',async i=>{
 const first='原公告 '+date(i),second='更正公告 '+date(i+1);
 const {report,url}=await collect(i,'<p>'+first+'</p><p>'+second+'</p>');
 const excerpt=report.split('### 网页摘录')[1];
 expect(excerpt).toContain(first);
 expect(excerpt).toContain(second);
 expect(excerpt).toContain(url);
});

it.each([
 ['登录','请先登录后查看详情'],
 ['密码表单','<form><input type="password"></form>'],
 ['一次性口令','<input autocomplete="one-time-code">'],
 ['验证码','请填写短信验证码'],
 ['API 令牌','Token: SYNTHETIC_ONLY'],
 ['Cookie','Cookie: SYNTHETIC_ONLY'],
 ['私有 MCP','https://host.example.org/mcp/server/synthetic'],
 ['超出摘要长度的敏感正文','公告'.repeat(1200)+' 密钥：SYNTHETIC_ONLY'],
 ['授权头','Authorization: Basic U1lOVEhFVElD'],
].map(([kind,body],i)=>({kind,body,i:i+22})))('withholds date and page contents on $kind',async({i,body})=>{
 const {report,delivery}=await collect(i,'<article>发布日期 '+date(i)+'</article><p>'+body+'</p>');
 expect(delivery.partial).toBe(true);
 expect(delivery.missing.join('')).toContain('手动核对');
 expect(report).not.toContain(date(i));
 expect(report).not.toContain('### 网页摘录');
 expect(report).not.toContain(body);
});
