import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {gzipSync} from 'node:zlib';
import {beforeEach, expect, it, vi} from 'vitest';
import {fetchPublicText, publicUrl, PublicPageRestricted} from '../../src/main/cowork/public-http';

const {get,lookup}=vi.hoisted(()=>({get:vi.fn(),lookup:vi.fn()}));
vi.mock('node:https',()=>({get}));
vi.mock('node:dns/promises',()=>({lookup}));

const url='https://www.example.org/search?q=茶';
const remote={address:'93.184.216.34',family:4};
const signal=new AbortController().signal;
beforeEach(()=>{
  get.mockReset();
  lookup.mockReset().mockResolvedValue([remote]);
});
function reply(body:Buffer|string,headers:Record<string,string>={},statusCode=200) {
  get.mockImplementationOnce((_options,done)=>{
    const message=Object.assign(Readable.from([Buffer.from(body)]),{headers:{'content-type':'text/html',...headers},statusCode});
    queueMicrotask(()=>done(message));
    return new EventEmitter();
  });
}

it('keeps only public HTTPS URLs without credentials',()=>{
  expect(publicUrl('https://WWW.example.org:443/find?q=茶#section')).toBe('https://www.example.org/find?q=%E8%8C%B6');
  for(const input of ['http://example.org','file:///tmp/x','https://user:pwd@example.org','https://example.org:444',
    'https://localhost','https://a.localhost.','https://host.local','https://host.internal','https://printer','https://127.1',
    'https://0x7f000001','https://[::ffff:7f00:1]','https://example.org/?access_token=fixture',
    'https://example.org/?%61piKey=fixture','https://example.org/?X-Amz-Signature=fixture','https://example.org/mcp/server/fixture',
    'https://example.org/?x-oss-security-token=fixture','https://example.org/?client_secret=fixture']){
    expect(()=>publicUrl(input),input).toThrow();
  }
});

it('fails closed on mixed DNS replies, special addresses and IPv4 tunnelling',async()=>{
  for(const address of ['10.1.2.3','0.0.0.0','100.64.0.1','127.0.0.1','172.20.1.1','169.254.169.254','168.63.129.16','192.168.2.3',
    '198.18.0.1','203.0.113.3','224.0.0.1','::1','fc00::1','fe80::1','::ffff:127.0.0.1','64:ff9b::1','2002::1','2001:db8::1','3fff::1']){
    lookup.mockResolvedValueOnce([remote,{address,family:address.includes(':')?6:4}]);
    await expect(fetchPublicText(url,signal)).rejects.toThrow();
  }
  expect(get).not.toHaveBeenCalled();
});

it('pins the validated address and keeps the host for TLS, with no cookies across redirects',async()=>{
  reply('',{location:'https://docs.example.org/next','set-cookie':'session=fixture'},302);
  lookup.mockResolvedValueOnce([remote]).mockResolvedValueOnce([{address:'2606:4700:4700::1111',family:6}]);
  reply(Buffer.from([0xd6,0xd0,0xce,0xc4]),{'content-type':'text/plain; charset=gb2312'});
  expect(await fetchPublicText(url,signal)).toEqual({url:'https://docs.example.org/next',text:'中文',contentType:'text/plain'});
  expect(lookup).toHaveBeenCalledTimes(2);
  const [first,second]=get.mock.calls.map(([options])=>options);
  expect(first).toMatchObject({agent:false,hostname:remote.address,servername:'www.example.org',path:'/search?q=%E8%8C%B6',headers:{Host:'www.example.org'}});
  expect(second).toMatchObject({agent:false,hostname:'2606:4700:4700::1111',servername:'docs.example.org',headers:{Host:'docs.example.org'}});
  expect(JSON.stringify([first.headers,second.headers])).not.toMatch(/cookie|authorization|referer/i);
});

it('checks every redirect, even if it resolves to the same host',async()=>{
  reply('',{location:'/next'},301);
  lookup.mockResolvedValueOnce([remote]).mockResolvedValueOnce([{address:'127.0.0.1',family:4}]);
  await expect(fetchPublicText(url,signal)).rejects.toThrow();
  expect(get).toHaveBeenCalledTimes(1);
  reply('',{location:'http://other.example.org/'},307);
  await expect(fetchPublicText(url,signal)).rejects.toThrow();
  expect(get).toHaveBeenCalledTimes(2);
});

it('stops redirects and signals access challenges without exposing the body',async()=>{
  for(let i=0;i<5;i++)reply('',{location:'/loop'},302);
  await expect(fetchPublicText(url,signal)).rejects.toThrow('跳转');
  expect(get).toHaveBeenCalledTimes(5);
  for(const status of [401,403,429]){
    reply('fixture-secret',{},status);
    const error=await fetchPublicText(url,signal).catch(error=>error);
    expect(error).toBeInstanceOf(PublicPageRestricted);
    expect(error.message).not.toContain('fixture-secret');
  }
});

it('limits binary and oversized responses, including decompressed bodies',async()=>{
  reply('binary',{'content-type':'image/png'});
  await expect(fetchPublicText(url,signal)).rejects.toThrow();
  const tooLarge=Buffer.alloc(4*1024*1024);
  reply(tooLarge);
  await expect(fetchPublicText(url,signal)).rejects.toThrow();
  reply(gzipSync(tooLarge),{'content-encoding':'gzip'});
  await expect(fetchPublicText(url,signal)).rejects.toThrow();
  reply(gzipSync('<meta charset=gbk>'),{'content-encoding':'gzip'});
  expect((await fetchPublicText(url,signal)).text).toBe('<meta charset=gbk>');
});

it('aborts a stalled lookup without opening a socket and hides upstream diagnostics',async()=>{
  const controller=new AbortController();
  lookup.mockImplementationOnce(()=>new Promise(()=>{}));
  const pending=fetchPublicText(url,controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
  lookup.mockRejectedValueOnce(new Error('fixture-secret'));
  await expect(fetchPublicText(url,signal)).rejects.not.toThrow('fixture-secret');
  expect(get).not.toHaveBeenCalled();
});
