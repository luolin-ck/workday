import {afterEach,expect,it,vi} from 'vitest';
import {bindWebResearch} from '../../src/main/cowork/web-research';
import * as http from '../../src/main/cowork/public-http';

const signal=new AbortController().signal;
const query='上海博物馆';
const rss={url:'https://www.bing.com/search',contentType:'text/xml',text:
 '<rss><item><title>Museum</title><link>https://museum.example.org/a</link></item></rss>'};
const ddg={url:'https://html.duckduckgo.com/html/',contentType:'text/html',text:
 '<a class="result__a" href="https://www.example.org/b">Other Museum</a>'};
const search=(web:ReturnType<typeof bindWebResearch>,value=query)=>web!.execute('workday_web_search',{query:value},signal);
afterEach(()=>{vi.restoreAllMocks();});

it('uses the backup provider only when necessary and never sends extra input',async()=>{
 const fetch=vi.spyOn(http,'fetchPublicText').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(ddg);
 const canSearch=vi.fn(async()=>false);
 const web=bindWebResearch('请联网搜索上海博物馆。补充信息不要带出。',canSearch);
 expect(await search(web)).toMatchObject({provider:'duckduckgo',results:[{title:'Other Museum'}]});
 expect(canSearch).not.toHaveBeenCalled();
 expect(fetch.mock.calls.map(([url])=>new URL(url).searchParams.get('q'))).toEqual([query,query]);
});

it('checks the chat scope for inferred terms and stops if the host declines',async()=>{
 const fetch=vi.spyOn(http,'fetchPublicText').mockResolvedValue(rss);
 const canSearch=vi.fn(async()=>false);
 const web=bindWebResearch('请润色这句话，1688 上有上海博物馆纪念品。',canSearch);
 await expect(search(web)).rejects.toMatchObject({code:'PERMISSION'});
 await expect(search(web,'纪念品')).rejects.toMatchObject({code:'PERMISSION'});
 expect(canSearch).toHaveBeenCalledTimes(1);
 expect(fetch).not.toHaveBeenCalled();
 expect(bindWebResearch('不要上网查，只用本地资料。',canSearch)).toBeUndefined();
});

it('checks reformulated follow-ups, rejects secrets and does not retry cancelled lookups',async()=>{
 const fetch=vi.spyOn(http,'fetchPublicText').mockResolvedValue(rss);
 const canSearch=vi.fn(async()=>true);
 const web=bindWebResearch('你在网上找',canSearch);
 await expect(search(web,'https://private.example.org/?key=x')).rejects.toMatchObject({code:'INVALID'});
 await search(web);
 expect(canSearch).toHaveBeenCalledExactlyOnceWith(query,signal);
 const abort=new AbortController();
 fetch.mockImplementationOnce(async()=>{abort.abort();throw Error('cancelled');});
 await expect(web!.execute('workday_web_search',{query},abort.signal)).rejects.toHaveProperty('name','AbortError');
 expect(fetch).toHaveBeenCalledTimes(2);
});

it('removes off-site results from site searches, even when the first provider ignores the site operator',async()=>{
 const fetch=vi.spyOn(http,'fetchPublicText').mockResolvedValueOnce(rss).mockResolvedValueOnce(ddg);
 const q='site:www.example.org museum';
 const web=bindWebResearch('联网搜索 '+q);
 expect(await search(web,q)).toMatchObject({provider:'duckduckgo',results:[{url:'https://www.example.org/b'}]});
 expect(fetch).toHaveBeenCalledTimes(2);
 await expect(web!.execute('workday_web_read',{url:'https://museum.example.org/a'},signal)).rejects.toMatchObject({code:'SCOPE'});
});

it('provides the marketplace search page as a lead, never a fabricated listing',async()=>{
 vi.spyOn(http,'fetchPublicText').mockResolvedValue(rss);
 const web=bindWebResearch('在1688上找保温杯');
 const result=await search(web,'1688 保温杯');
 expect(result).toMatchObject({provider:'1688',results:[{url:expect.stringMatching(/^https:\/\/s\.1688\.com\/selloffer\//)}]});
 expect(new URL(result.results?.[0].url??'').searchParams.get('keywords')).toBe('保温杯');
});
