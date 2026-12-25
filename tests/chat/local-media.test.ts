import {afterEach,expect,it,vi} from 'vitest';
import {readFile} from 'node:fs/promises';
import type {FileHandle} from 'node:fs/promises';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {spawn} from 'node:child_process';

vi.mock('node:child_process',()=>({spawn:vi.fn()}));
afterEach(()=>{vi.clearAllMocks();vi.useRealTimers();});
it('maps only a verified read-only regular fd and keeps the legacy stdin code path',async()=>{
 const swift=await readFile('native/chat-attachments.swift','utf8');
 expect(swift).toMatch(/fstat\(.*&/);
 expect(swift).toMatch(/O_ACCMODE.*O_RDONLY/);
 expect(swift).toContain('S_IFREG');
 expect(swift).toContain('st_size');
 expect(swift).toMatch(/mmap\(nil,.*PROT_READ, MAP_PRIVATE/);
 expect(swift).toContain('deallocator: .unmap');
 expect(swift).toContain('FileHandle.standardInput');
 expect(swift).toContain('CGImageDestinationAddImage(target, clean');
 expect(swift).toContain('width * height <= 40_000_000');
});
it('uses a bounded UTF-16 PDF excerpt with lookahead across pages and avoids splitting emoji',async()=>{
 const swift=await readFile('native/chat-attachments.swift','utf8');
 const code=swift.slice(swift.indexOf('func pdfExcerpt'),swift.indexOf('func localMedia'));
 expect(code).toContain('12_000');
 expect(code).toContain('document.pageCount');
 expect(code).not.toContain('<= 50');
 expect(code).toContain('utf16');
 expect(code).toContain('isLeadSurrogate');
 expect(code).toContain('isTrailSurrogate');
 expect(code).toContain('nextOffset');
 expect(code).toContain('NO_TEXT');
 expect(code).toContain('ENCRYPTED');
});

import {localMedia} from '../../src/main/chat/local-media';
const size=512*1024*1024;
const stat={size,isFile:()=>true,dev:1,ino:12,ctimeMs:100,mtimeMs:101};
const file=()=>({fd:123,stat:vi.fn(async()=>stat)} as unknown as FileHandle);
function fixture(payload:unknown,status:number|null=0){
 const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),kill:vi.fn(()=>{setImmediate(()=>child.emit('close',null));return true;})});
 vi.mocked(spawn).mockImplementationOnce((()=>{
  if(status!==null)setImmediate(()=>{
   child.stdout.end(typeof payload==='string'?payload:JSON.stringify(payload));
   child.emit('close',status);
  });
  return child;
 }) as unknown as typeof spawn);
 return child;
}
const good={ok:true,mime:'application/pdf',text:'章😀节',nextOffset:100004};
it('passes the open fd only and accepts non-BMP character pages beyond the old limits',async()=>{
 fixture(good);
 const handle=file();
 expect(await localMedia(handle,'pdf',100000)).toEqual({mime:good.mime,text:good.text,nextOffset:100004});
 const [executable,args,options]=vi.mocked(spawn).mock.calls[0] as unknown as [string,string[],{stdio:unknown[]}];
 expect(executable.endsWith('/native/chat-attachments')).toBe(true);
 expect(args).toEqual(['--local','pdf',String(size),'100000']);
 expect(options.stdio).toEqual(['ignore','pipe','ignore',123]);
 fixture({...good,nextOffset:null});
 expect(await localMedia(handle,'pdf',100004)).toMatchObject({nextOffset:null});
});
it('only accepts verified image output and never returns extra metadata',async()=>{
 const png=Buffer.from([137,80,78,71,13,10,26,10,0]).toString('base64');
 fixture({ok:true,mime:'image/png',data:png});
 expect(await localMedia(file(),'image',0)).toEqual({mime:'image/png',dataUrl:'data:image/png;base64,'+png});
 fixture({ok:true,mime:'image/jpeg',data:png});
 await expect(localMedia(file(),'image',0)).rejects.toMatchObject({code:'UNAVAILABLE'});
});
it.each([{nextOffset:100000},{nextOffset:100001},{nextOffset:undefined},{text:'x'.repeat(12001),nextOffset:null},{text:'\ud83d',nextOffset:null},{data:'private'},{mime:'image/jpeg'}])('rejects a malformed or nonadvancing PDF result %#',async change=>{
 fixture({...good,...change});
 await expect(localMedia(file(),'pdf',100000)).rejects.toMatchObject({code:'UNAVAILABLE'});
});
it.each([['NO_TEXT','扫描件'],['ENCRYPTED','加密'],['INVALID','损坏']])('explains %s without disclosing native data',async(code,detail)=>{
 fixture({ok:false,code},1);
 await expect(localMedia(file(),'pdf',0)).rejects.toThrow(detail);
});
it('checks source identity at completion and rejects an unexpected helper exit',async()=>{
 const handle=file();
 vi.mocked(handle.stat).mockResolvedValueOnce(stat as any).mockResolvedValueOnce({...stat,ctimeMs:110} as any);
 fixture(good);
 await expect(localMedia(handle,'pdf',100000)).rejects.toMatchObject({code:'CONFLICT'});
 fixture(good,1);
 await expect(localMedia(file(),'pdf',100000)).rejects.toMatchObject({code:'UNAVAILABLE'});
});
it('avoids running for an invalid offset or pre-cancelled request',async()=>{
 await expect(localMedia(file(),'pdf',-1)).rejects.toMatchObject({code:'INVALID'});
 await expect(localMedia(file(),'image',12)).rejects.toMatchObject({code:'INVALID'});
 await expect(localMedia(file(),'pdf',0,AbortSignal.abort())).rejects.toMatchObject({code:'CANCELLED'});
 expect(spawn).not.toHaveBeenCalled();
});
it('bounds output and terminates cancelled extraction',async()=>{
 const capped=fixture('x'.repeat(129*1024));
 await expect(localMedia(file(),'pdf',0)).rejects.toMatchObject({code:'LIMIT'});
 expect(capped.kill).toHaveBeenCalledWith('SIGTERM');
 const controller=new AbortController(),pendingChild=fixture('',null);
 const pending=localMedia(file(),'pdf',0,controller.signal);
 await vi.waitFor(()=>expect(spawn).toHaveBeenCalledTimes(2));
 controller.abort();
 await expect(pending).rejects.toMatchObject({code:'CANCELLED'});
 expect(pendingChild.kill).toHaveBeenCalledWith('SIGTERM');
});
