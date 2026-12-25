import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';
import {readChatAttachment} from '../../src/main/chat/chat-attachments';
import {normalizeSnapshot} from '../../src/main/chat/chat-protocol';
import {localMedia} from '../../src/main/chat/local-media';

vi.mock('electron',()=>({session:{}}));
vi.mock('../../src/main/chat/local-media',()=>({localMedia:vi.fn()}));
const name='workday_attachment_read';
async function prepare(f:Awaited<ReturnType<typeof fixture>>,files:string[]){
 f.pick(files);
 const owner={projectId:null,conversationId:f.chat.id,draftKey:f.chat.id};
 const attachmentRefs=await f.service.call('context.attachments.pick',{owner});
 return ()=>f.service.call('chat.send',{conversationId:f.chat.id,text:'Check the end',model:f.model,owner,context:{...emptyContext(),attachmentRefs}});
}
it('finds the end of a selected file over 10 MiB without putting its path or body into the model input',async()=>{
 const f=await fixture(),file=path.join(f.dir,'large.log'),small=path.join(f.dir,'intro.txt');
 const count=11*1024*1024;
 await fs.writeFile(file,'x'.repeat(count)+'\n末尾🔖END');
 await fs.writeFile(small,'intro');
 const send=await prepare(f,[small,file]),results:any[]=[];
 f.response(async turn=>{
  const search=JSON.parse(await turn.onTool(randomUUID(),name,{index:1,query:'末尾'}));
  results.push(search);
  if(search.matches?.length)results.push(JSON.parse(await turn.onTool(randomUUID(),name,{index:1,offset:search.matches[0].offset})));
  await turn.onDelta('checked');
 });
 const sent=await send();
 await done(f,sent);
 const initial=f.host.nativeTurns.find(turn=>turn.tools.some(t=>t.name===name))!;
 expect(initial.tools.find(t=>t.name===name)?.parameters).toMatchObject({properties:{index:{enum:[1]}}});
 const prompt=JSON.stringify(initial.nativeHistory);
 expect(prompt.length).toBeLessThan(30000);
 expect(prompt).not.toContain(f.dir);
 expect(prompt).not.toContain('末尾');
 expect(results[0].matches[0]).toMatchObject({line:2,offset:count+1});
 expect(results[1]).toMatchObject({text:'末尾🔖END',nextOffset:null});
 const message=f.store.get<any>('messages',sent.userMessageId);
 expect(normalizeSnapshot(message.snapshot)?.attachments[1].size).toBe((await fs.stat(file)).size);
 expect(JSON.stringify(f.store.get('requests',sent.requestId))).not.toContain(f.dir);
 f.response(async turn=>turn.onDelta('next'));
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text:'hello',model:f.model,context:emptyContext()}));
 expect(f.host.nativeTurns.at(-1)?.tools.some(t=>t.name===name)).toBe(false);
});
it('keeps long text bound to its original file, checks more than the first page and accepts no arbitrary path',async()=>{
 const f=await fixture(),file=path.join(f.dir,'notes.md');
 await fs.writeFile(file,'我'.repeat(30001));
 const send=await prepare(f,[file]),results:string[]=[];
 f.response(async turn=>{
  if(results.length)return turn.onDelta('done');
  results.push(await turn.onTool(randomUUID(),name,{index:0,offset:30000}));
  await fs.rename(file,file+'.old');
  await fs.writeFile(file,'REPLACEMENT');
  results.push(await turn.onTool(randomUUID(),name,{index:0}));

  await turn.onDelta('done');
 });
 const sent=await send();
 await done(f,sent);
 expect(JSON.parse(results[0])).toMatchObject({nextOffset:null,text:'我'});
 expect(results[1]).toMatch(/变化|重新选择/);
 expect(results[1]).not.toContain('REPLACEMENT');
 const request=f.store.get<any>('requests',sent.requestId);
 await expect(f.service.localAttachments.read(request,{index:0,path:file+'.old'},AbortSignal.timeout(2000))).rejects.toMatchObject({code:'INVALID'});
 await fs.writeFile(file,'a'.repeat(130000)+'\0');
 await expect(readChatAttachment(file)).rejects.toThrow();
 await fs.writeFile(file,'b'.repeat(131065)+' https://example.invalid/mcp/server/private');
 await expect(readChatAttachment(file)).rejects.toThrow(/MCP/);
});
it('uses verified file descriptors for oversized images and resumes local PDF text on demand',async()=>{
 const f=await fixture(),pdf=path.join(f.dir,'notes.pdf'),jpg=path.join(f.dir,'photo.jpg');
 await fs.writeFile(pdf,'%PDF-');
 await fs.writeFile(jpg,Buffer.from([255,216,255]));
 for(const file of [pdf,jpg])await fs.truncate(file,20*1024**2);
 vi.mocked(localMedia).mockImplementation(async (handle,kind,offset)=>{
  expect((await handle.stat()).size).toBe(20*1024**2);
  if(kind==='image')return {mime:'image/jpeg',dataUrl:'data:image/jpeg;base64,/9j/'};
  return {mime:'application/pdf',text:offset?'LAST':'FIRST',nextOffset:offset?null:5};
 });
 expect(await readChatAttachment(jpg)).toMatchObject({mime:'image/jpeg',size:20*1024**2});
 const send=await prepare(f,[pdf]),results:string[]=[];
 f.response(async turn=>{
  results.push(await turn.onTool(randomUUID(),name,{index:0,offset:5}));
  await turn.onDelta('done');
 });
 await done(f,await send());
 expect(JSON.stringify(f.host.nativeTurns[0].nativeHistory)).toContain('FIRST');
 expect(JSON.parse(results[0])).toMatchObject({text:'LAST',nextOffset:null});
});
it('takes native clipboard file metadata only for the exact local selection and previews that original',async()=>{
 const f=await fixture(),file=path.join(f.dir,'report.txt');
 await fs.writeFile(file,'y'.repeat(11*1024**2)+'TAIL');
 const {size,mtimeMs}=await fs.stat(file);
 const owner={projectId:null,conversationId:f.chat.id,draftKey:f.chat.id};
 const info={localPath:file,name:path.basename(file),size,lastModified:Math.floor(mtimeMs)};
 const paste=(meta:unknown)=>f.service.pasteAttachments(owner,[meta as any]);
 for(const change of [{name:'unrelated.txt'},{size:1},{lastModified:0},{bytes:Buffer.from('bad')}]){
  await expect(paste({...info,...change})).rejects.toThrow();
 }
 const attachmentRefs=await paste(info);
 expect(JSON.stringify(attachmentRefs)).not.toContain(f.dir);
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'check',model:f.model,owner,context:{...emptyContext(),attachmentRefs}});
 await done(f,sent);
 const request=f.store.get<any>('requests',sent.requestId);
 const {resource}=await import('../../src/main/browser/resources');
 const result=await resource(f.service,owner,{kind:'attachment',messageId:sent.userMessageId,index:0});
 expect(result.disk?.size).toBe(size);
 expect(f.service.localAttachments.preview({...request,inputHash:'changed'},0)).toBeUndefined();
 expect(f.service.localAttachments.preview({...request,conversationId:randomUUID()},0)).toBeUndefined();
});
it('keeps six individually small files readable when their combined text would overflow one message',async()=>{
 const f=await fixture();
 const files=await Promise.all(Array.from({length:6},async(_,i)=>{
  const file=path.join(f.dir,'part'+i+'.txt');
  await fs.writeFile(file,'文'.repeat(26000)+'END-'+i);
  return file;
 }));
 const send=await prepare(f,files);
 const results:string[]=[];
 f.response(async turn=>{
  results.push(await turn.onTool(randomUUID(),name,{index:5,offset:26000}));
  await turn.onDelta('done');
 });
 await done(f,await send());
 expect(JSON.parse(results[0])).toMatchObject({text:'END-5',nextOffset:null});
});
