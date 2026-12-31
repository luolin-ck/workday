import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {beforeEach, expect, it, vi} from 'vitest';
import {fetchPublicText} from '../../src/main/cowork/public-http';
import {readEmployeeWeb,validateEmployeeUrl} from '../../src/main/browser/employee-web';

const {get,lookup}=vi.hoisted(()=>({get:vi.fn(),lookup:vi.fn()}));
vi.mock('node:https',()=>({get}));
vi.mock('node:dns/promises',()=>({lookup}));

const url='https://status.example.org/update';
const remote={address:'93.184.216.34',family:4};
const request={url,projectId:'project',scheduleId:'schedule',signal:new AbortController().signal};
beforeEach(()=>{
  get.mockReset();
  lookup.mockReset().mockResolvedValue([remote]);
});
function reply(body:string|Readable,headers:Record<string,string|undefined>={},statusCode=200){
  const stream=Object.assign(typeof body==='string'?Readable.from([Buffer.from(body)]):body,
    {headers:{'content-type':'text/html',...headers},statusCode});
  get.mockImplementationOnce((_options,done)=>{
    queueMicrotask(()=>done(stream));
    return new EventEmitter();
  });
  return stream;
}

it.each(['/other','https://target.example.org/next'])('never follows a scheduled source redirect to %s',async location=>{
  const first=reply('',{location},302);
  reply('<p>Outside the scheduled URL</p>');
  await expect(fetchPublicText(url,request.signal,'single-page')).rejects.toThrow();
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(1);
  expect(first.destroyed).toBe(true);
});

it.each([
  {'content-disposition':'attachment; filename="download.md"'},
  {'refresh':'2;url=/login'},
  {'content-type':'application/json'},
])('declines non-page responses before consuming their bodies',async headers=>{
  const stream=reply('never read',headers);
  await expect(fetchPublicText(url,request.signal,'single-page')).rejects.toThrow();
  expect(stream.destroyed).toBe(true);
  expect(stream.readableDidRead).toBe(false);
});

it('binds only a bounded public document URL without login or secret-bearing parameters',()=>{
  expect(validateEmployeeUrl('https://WWW.example.org:443/周报')).toBe('https://www.example.org/%E5%91%A8%E6%8A%A5');
  for(const value of [
    'http://example.org','https://localhost/status','https://report.internal/','https://127.1',
    'https://[::1]/','https://user@example.org/','https://example.org/a?field=1',
    'https://example.org/a#frag','https://example.org/a?','https://example.org/a#',
    'https://example.org/a/login','https://example.org/%74oken/value','https://example.org/secret%3Dtest',
    'https://example.org/a;session=value','https://example.org/x%3Ftoken%3Dtest','https://example.org/mcp/server/value',
    'https://example.org/hooks/data','https://example.org/webhook/update','https://example.org/'+ '中'.repeat(320)
  ])expect(()=>validateEmployeeUrl(value)).toThrow();
});

it('requires both project and schedule ownership before any network work',async()=>{
  for(const bad of [{projectId:''},{scheduleId:'  '},{url:url+'?x=1'}]){
    await expect(readEmployeeWeb({...request,...bad})).rejects.toThrow();
  }
  expect(lookup).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

it('extracts only bounded public text without browser state or subrequests',async()=>{
  const stream=reply('<head><title>本周 &amp; 计划</title></head>'+
    '<script src="https://outside.example.org/"></script><iframe src="/more">隐藏</iframe>'+
    '<img src="/cover"><p>公开资料</p><input value="隐藏"><div hidden>隐藏</div><p>'+'进'.repeat(4000)+'</p>',
    {'set-cookie':'sample=never'});
  const page=await readEmployeeWeb(request);
  expect(page.title).toEqual('本周 & 计划');
  expect(page.text).toMatch(/^公开资料\n进/);
  expect(page.text.length).toBeLessThanOrEqual(2000);
  expect(page.text).not.toMatch(/隐藏|outside/);
  expect(stream.destroyed).toBe(true);
  expect(get).toHaveBeenCalledTimes(1);
  expect(get.mock.calls[0][0]).toMatchObject({agent:false,hostname:remote.address,servername:'status.example.org',path:'/update',rejectUnauthorized:true});
  expect(JSON.stringify(get.mock.calls[0][0].headers)).not.toMatch(/cookie|authorization|referer|schedule|project/i);
});

it('keeps public reads independent across projects, schedules, and same-role runs',async()=>{
  reply('A',{'set-cookie':'test=first'});
  reply('B');
  reply('C');
  const [a,b]=await Promise.all([
    readEmployeeWeb(request),
    readEmployeeWeb({...request,projectId:'other',scheduleId:'other-schedule'}),
  ]);
  const c=await readEmployeeWeb(request);
  expect([a.text,b.text,c.text]).toEqual(['A','B','C']);
  expect(lookup).toHaveBeenCalledTimes(3);
  expect(get).toHaveBeenCalledTimes(3);
  for(const [options] of get.mock.calls)expect(JSON.stringify(options.headers)).not.toMatch(/cookie|authorization|referer|project|schedule/i);
});

it('stops on authentication, sensitive material, challenges or an empty script shell',async()=>{
  for(const body of [
    '<p>欢迎登录</p><form><input type="password"></form>', '<p>请完成安全验证</p>',
    '<input autocomplete="one-time-code"><p>OTP</p>', '<script src="/render"></script>',
    '<title>登录</title><p>会员中心</p>', '<p>请先登录后查看详情</p>'+'x'.repeat(900),
    '<p>Token: sample</p>', '<p>请填写短信验证码</p>',
    '<p>https://host.example.org/mcp/server/fixture</p>', '<title>API_KEY=sample</title><p>Welcome</p>',
    '<p>请先登录</p><p>sample</p>',
  ]){
    reply(body);
    await expect(readEmployeeWeb(request)).rejects.toThrow('手动核对');
  }
  reply('sample',{},403);
  await expect(readEmployeeWeb(request)).rejects.not.toThrow('sample');
});

it('pins fresh DNS answers and refuses a mixed private answer',async()=>{
  lookup.mockResolvedValueOnce([remote,{address:'127.0.0.1',family:4}]);
  await expect(readEmployeeWeb(request)).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
});

it('aborting a pending request drops late responses without interrupting other jobs',async()=>{
  const c=new AbortController();
  const stream=reply(new Readable({read(){}}));
  reply('second',{'content-type':'text/plain'});
  const pending=readEmployeeWeb({...request,signal:c.signal});
  const other=await readEmployeeWeb({...request,scheduleId:'other'});
  expect(other.text).toBe('second');
  c.abort();
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
  expect(stream.destroyed).toBe(true);
});

it('releases the response stream when the deadline expires',async()=>{
  const c=new AbortController();
  const timer=vi.spyOn(AbortSignal,'timeout').mockReturnValueOnce(c.signal);
  try{
    const stream=reply(new Readable({read(){c.abort();}}));
    await expect(readEmployeeWeb(request)).rejects.toThrow('超时');
    expect(stream.destroyed).toBe(true);
  }finally{timer.mockRestore();}
});
