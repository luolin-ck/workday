import {afterEach,describe,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Holidays,noticeFromSearch,officialUrl,parseHolidayNotice} from '../../src/main/calendar/holidays';
import {safeFetch} from '../../src/main/network';
import {schemas} from '../../src/main/schemas';
import {atomicWrite} from '../../src/main/storage/store';

const notices={2025:await fs.readFile('tests/fixtures/holidays-2025.html','utf8'),2026:await fs.readFile('tests/fixtures/holidays-2026.html','utf8'),2027:await fs.readFile('tests/fixtures/holidays-2027.html','utf8')};
const urls={2025:'https://www.gov.cn/zhengce/zhengceku/202411/content_6986383.htm',2026:'https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm',2027:'https://www.gov.cn/zhengce/zhengceku/202611/content_7085102.htm'};
const title=(year:number)=>`国务院办公厅关于${year}年部分节假日安排的通知`;
const missing={code:1001,msg:'抱歉，没有找到相关结果',data:[],searchVO:null};
const result=(year:keyof typeof notices)=>({code:200,msg:'成功',data:[],searchVO:{listVO:[{title:title(year).replace(String(year),`<em>${year}</em>`),puborg:'国务院办公厅',url:urls[year]}]}});
const json=(data:unknown)=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json;charset=UTF-8'}});
const html=(year:keyof typeof notices)=>new Response(notices[year],{headers:{'Content-Type':'text/html;charset=utf-8'}});
const dirs:string[]=[];afterEach(async()=>{vi.unstubAllGlobals();for(const d of dirs.splice(0))await fs.rm(d,{recursive:true,force:true});});
const unknownArrangements=[
 ['independent paragraph',notices[2026].replace('</div>','<p>补充安排：10月12日（周一）上班。</p></div>')],
 ['extra arrangement in parentheses',notices[2026].replace('10月10日（周六）上班。','10月10日（周六，10月12日也上班）上班。')],
 ['unwrapped body text',notices[2026].replace('</div>','补充安排：10月12日上班。</div>')],
 ['extra rest paragraph',notices[2026].replace('</div>','<p>补充安排：10月12日休息。</p></div>')],
 ['Chinese date paragraph',notices[2026].replace('</div>','<p>十月十二日放假。</p></div>')],
 ['unparsed holiday extension',notices[2026].replace('</div>','<p>国庆假期调整至八天。</p></div>')],
 ['modified policy introduction',notices[2025].replace('合并放假8天。','合并放假8天。10月12日上班。')],
 ['unknown lunar comment',notices[2026].replace('农历正月初七、周一','农历正月初七、周一，10月12日放假')]
 ] as const;
async function fixture(fetcher=vi.fn(async(url:string)=>url.includes('search-gov')?json(result(2026)):html(2026)),persist=atomicWrite){await fs.mkdir('test-data',{recursive:true});const directory=await fs.mkdtemp(path.resolve('test-data/holidays-'));dirs.push(directory);return {directory,fetcher,holidays:new Holidays(directory,fetcher,persist)};}

describe('official holiday notice parsing',()=>{
 it('expands the complete official 2027 schedule, including lunar New Year day eight and Wednesday holidays',()=>{
  const days=parseHolidayNotice(notices[2027],2027);
  const rest:Record<string,string[]>={
   '元旦':['01-01','01-02','01-03'],
   '春节':['02-05','02-06','02-07','02-08','02-09','02-10','02-11','02-12','02-13'],
   '清明节':['04-03','04-04','04-05'],
   '劳动节':['05-01','05-02','05-03','05-04','05-05'],
   '端午节':['06-09'],'中秋节':['09-15'],
   '国庆节':['10-01','10-02','10-03','10-04','10-05','10-06','10-07']
  };
  expect(days).toHaveLength(34);
  for(const [name,dates] of Object.entries(rest))expect(days.filter(d=>d.kind==='rest'&&d.name===name).map(d=>d.date)).toEqual(dates.map(d=>`2027-${d}`));
  expect(days.filter(d=>d.kind==='work').map(d=>[d.date,d.name])).toEqual([
   ['2027-01-31','春节'],['2027-02-14','春节'],['2027-05-08','劳动节'],['2027-09-26','国庆节'],['2027-10-09','国庆节']
  ]);
 });
 it('expands actual 2026 notice and correct National Day adjustments',()=>{const days=parseHolidayNotice(notices[2026],2026);expect(days).toHaveLength(39);expect(days.filter(d=>d.kind==='rest'&&d.name==='国庆节').map(d=>d.date)).toEqual(['2026-10-01','2026-10-02','2026-10-03','2026-10-04','2026-10-05','2026-10-06','2026-10-07']);expect(days.find(d=>d.date==='2026-10-10')).toMatchObject({kind:'work',name:'国庆节'});expect(days.find(d=>d.date==='2026-09-20')?.kind).toBe('work');});
 it('supports faithful 2025 single day, cross-month and combined festivals',()=>{const days=parseHolidayNotice(notices[2025],2025);expect(days).toHaveLength(33);expect(days.find(d=>d.date==='2025-01-01')?.kind).toBe('rest');expect(days.find(d=>d.date==='2025-02-04')?.name).toBe('春节');expect(days.find(d=>d.date==='2025-06-02')?.name).toBe('端午节');expect(days.find(d=>d.date==='2025-10-08')).toMatchObject({name:'国庆节、中秋节',kind:'rest'});});
 it.each(unknownArrangements)('rejects unparsed %s with HOLIDAY_FORMAT',(_,body)=>{try{parseHolidayNotice(body,body.includes('国务院办公厅关于2025年')?2025:2026);throw new Error('Unsupported arrangement was accepted');}catch(error){expect(error).toMatchObject({code:'HOLIDAY_FORMAT'});}});
 it.each([
  ['wrong year',notices[2026].replaceAll('2026','2027')],
  ['invalid date',notices[2026].replace('2月15日','2月30日')],
  ['wrong count',notices[2026].replace('共9天','共8天')],
  ['conflict',notices[2026].replace('10月10日','10月1日')],
  ['missing festival',notices[2026].replace(/<p>六、中秋节：[\s\S]*?<\/p>/,'')],
  ['unsupported extra date',notices[2026].replace('10月10日（周六）上班。','10月10日（周六）上班。10月12日也休息。')],
  ['truncated block',notices[2026].replace('</div>','')],
  ['cross-year ambiguity',notices[2026].replace('1月1日（周四）至3日（周六）','12月31日（周四）至1月2日（周六）')]
 ])('rejects entire %s instead of publishing partial dates',(_,body)=>{expect(()=>parseHolidayNotice(body,2026)).toThrow();});
 it('accepts only exact official candidates, deduplicates and distinguishes empty results',()=>{expect(noticeFromSearch(result(2026),2026)).toBe(urls[2026]);expect(noticeFromSearch(missing,2027)).toBeNull();const duplicate=result(2026);duplicate.searchVO.listVO.push(duplicate.searchVO.listVO[0]);expect(noticeFromSearch(duplicate,2026)).toBe(urls[2026]);expect(noticeFromSearch(result(2025),2026)).toBeNull();});
 it.each([{...missing,msg:'server busy'},{...missing,data:[1]},{...missing,searchVO:{}},{...missing,code:500},{code:200,msg:'ok',data:[],searchVO:{}},{...result(2026),searchVO:{listVO:[{title:title(2026),puborg:'其他部门',url:urls[2026]}]}}])('rejects malformed search response %#',body=>expect(()=>noticeFromSearch(body,2026)).toThrow());
 it('rejects ambiguous notifications and nonofficial/credential/redirect-like URLs',()=>{const ambiguous=result(2026);ambiguous.searchVO.listVO.push({...ambiguous.searchVO.listVO[0],url:'https://www.gov.cn/zhengce/zhengceku/202511/content_123.htm'});expect(()=>noticeFromSearch(ambiguous,2026)).toThrow('多份');for(const value of ['https://www.gov.cn.evil.test/zhengce/zhengceku/202511/content_7047091.htm','https://user:secret@www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm',urls[2026]+'?next=https://evil.test','http://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm','https://www.gov.cn:444/zhengce/zhengceku/202511/content_7047091.htm'])expect(()=>officialUrl(value,'notice')).toThrow();});
});

describe('holiday cache and fixed official network boundary',()=>{
 it('fetches and persists the official 2027 notice for offline reuse',async()=>{
  const f=await fixture(vi.fn(async url=>url.includes('search-gov')?json(result(2027)):html(2027)));
  const first=await f.holidays.query(2027,true);
  expect(first).toMatchObject({year:2027,status:'updated',data:{sourceUrl:urls[2027],sourceTitle:title(2027)}});
  expect(first.data?.days).toHaveLength(34);expect(f.fetcher).toHaveBeenCalledTimes(2);
  const offline=vi.fn(async()=>{throw new Error('offline');});
  expect(await new Holidays(f.directory,offline).query(2027)).toMatchObject({status:'cached',data:first.data});
  expect(offline).not.toHaveBeenCalled();
 });
 it('saves verified result and new offline instance reuses it; model query URLs remain rejected',async()=>{const f=await fixture();const first=await f.holidays.query(2026);expect(first.status).toBe('updated');expect(f.fetcher).toHaveBeenCalledTimes(2);const offline=vi.fn(async()=>{throw new Error('offline');});expect(await new Holidays(f.directory,offline).query(2026)).toMatchObject({status:'cached',data:first.data});expect(offline).not.toHaveBeenCalled();expect(await f.holidays.source(2026)).toBe(urls[2026]);await expect(safeFetch('https://example.com/v1?token=value')).rejects.toThrow('查询');});
 it('keeps old byte-identical cache for network, format and disk failures',async()=>{const f=await fixture();const old=(await f.holidays.query(2026)).data;const file=path.join(f.directory,'holidays/2026.json'),before=await fs.readFile(file,'utf8');const network=new Holidays(f.directory,async()=>{throw new Error('offline');});expect(await network.query(2026,true)).toMatchObject({status:'error',data:old});const format=new Holidays(f.directory,async url=>url.includes('search-gov')?json(result(2026)):new Response(notices[2026].replace('共9天','共1天'),{headers:{'Content-Type':'text/html'}}));expect(await format.query(2026,true)).toMatchObject({status:'error',data:old});const disk=new Holidays(f.directory,f.fetcher,async()=>{throw Object.assign(new Error('full'),{code:'ENOSPC'});});expect(await disk.query(2026,true)).toMatchObject({status:'error',data:old,message:'节假日缓存保存失败'});expect(await fs.readFile(file,'utf8')).toBe(before);});
 it.each(unknownArrangements)('refresh with %s rejects whole year and preserves old cache bytes',async(_,body)=>{const year=body.includes('国务院办公厅关于2025年')?2025:2026;const f=await fixture(vi.fn(async url=>url.includes('search-gov')?json(result(year)):html(year)));const old=(await f.holidays.query(year)).data;const file=path.join(f.directory,`holidays/${year}.json`),before=await fs.readFile(file,'utf8');const persist=vi.fn(atomicWrite);const invalid=new Holidays(f.directory,async url=>url.includes('search-gov')?json(result(year)):new Response(body,{headers:{'Content-Type':'text/html'}}),persist);expect(await invalid.query(year,true)).toMatchObject({status:'error',data:old});expect(persist).not.toHaveBeenCalled();expect(await fs.readFile(file,'utf8')).toBe(before);});
 it('deduplicates concurrent same-year requests but never mixes different years or caches misses',async()=>{const fetcher=vi.fn(async(url:string)=>{await new Promise(r=>setTimeout(r,10));if(url.includes('search-gov')){const year=Number(new URL(url).searchParams.get('q')?.slice(0,4));return json(year===2027?missing:result(year as 2025|2026));}return html(url===urls[2025]?2025:2026);});const f=await fixture(fetcher);const a=f.holidays.query(2026,true),b=f.holidays.query(2026,true);expect(a).toBe(b);const results=await Promise.all([a,f.holidays.query(2025),f.holidays.query(2027)]);expect(results.map(r=>[r.year,r.status])).toEqual([[2026,'updated'],[2025,'updated'],[2027,'not-found']]);expect(results[1].data?.days.every(d=>d.date.startsWith('2025-'))).toBe(true);expect(await fs.readdir(path.join(f.directory,'holidays'))).toEqual(['2025.json','2026.json']);expect(fetcher).toHaveBeenCalledTimes(5);await f.holidays.query(2027);expect(fetcher).toHaveBeenCalledTimes(6);});
 it('miss or malformed empty response on refresh preserves a previously verified cache',async()=>{const f=await fixture();const old=(await f.holidays.query(2026)).data;expect(await new Holidays(f.directory,async()=>json(missing)).query(2026,true)).toMatchObject({status:'not-found',data:old,message:'暂未查询到官方安排'});expect(await new Holidays(f.directory,async()=>json({...missing,msg:'busy'})).query(2026,true)).toMatchObject({status:'error',data:old});});
 it('ignores corrupted, foreign-source, wrong-version, wrong-year and duplicate-date caches',async()=>{const f=await fixture();await f.holidays.query(2026);const file=path.join(f.directory,'holidays/2026.json'),valid=JSON.parse(await fs.readFile(file,'utf8'));const offline=async()=>{throw new Error('offline');};for(const value of [{...valid,parserVersion:2},{...valid,year:2025},{...valid,sourceUrl:'https://evil.test/notice'},{...valid,days:[...valid.days,valid.days[0]]},'{bad']){await fs.writeFile(file,typeof value==='string'?value:JSON.stringify(value));expect(await new Holidays(f.directory,offline).query(2026)).toMatchObject({status:'error',data:null});}});
 it('limits response type, bytes, UTF8 and total timeout; production uses no credentials and denies redirects',async()=>{const responses=[new Response('{}',{headers:{'Content-Type':'text/plain'}}),new Response('{}',{headers:{'Content-Type':'application/json','Content-Length':'1048577'}}),new Response(new Uint8Array([255]),{headers:{'Content-Type':'application/json'}}),new Response('x'.repeat(1048577),{headers:{'Content-Type':'application/json'}})];for(const response of responses){const f=await fixture(vi.fn(async()=>response));expect(await f.holidays.query(2026)).toMatchObject({status:'error',data:null});}
  const f=await fixture(vi.fn(async()=>{throw new DOMException('expired','TimeoutError');}));expect((await f.holidays.query(2026)).message).toContain('超时');const fetcher=vi.fn(async(url:string,init?:RequestInit)=>{expect(init?.redirect).toBe('error');expect(init?.credentials).toBe('omit');expect(init?.signal).toBeDefined();expect(JSON.stringify(init?.headers)).not.toMatch(/authorization|cookie/i);return url.includes('search-gov')?json(result(2026)):html(2026);});vi.stubGlobal('fetch',fetcher);const realBoundary=new Holidays(f.directory);expect((await realBoundary.query(2026)).status).toBe('updated');expect(fetcher).toHaveBeenCalledTimes(2);
 });
 it('strict IPC only permits bounded integer year and cannot receive an arbitrary source URL',()=>{expect(schemas['holidays.query'].safeParse({year:2026,refresh:true}).success).toBe(true);for(const payload of [{year:1999},{year:2101},{year:2026.5},{year:'2026'},{year:2026,url:'https://evil.test'}])expect(schemas['holidays.query'].safeParse(payload).success).toBe(false);expect(schemas['holidays.openSource'].safeParse({year:2026,url:'https://evil.test'}).success).toBe(false);});
 it('cancels an oversized response stream instead of leaving remote bytes flowing',async()=>{for(const header of [false,true]){const cancel=vi.fn();const stream=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new Uint8Array(1048577));},cancel});const f=await fixture(vi.fn(async()=>new Response(stream,{headers:{'Content-Type':'application/json',...(header?{'Content-Length':'1048577'}:{})}})));expect((await f.holidays.query(2026)).status).toBe('error');expect(cancel).toHaveBeenCalledOnce();}});
});
