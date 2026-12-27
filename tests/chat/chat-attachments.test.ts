import {afterEach,beforeAll,afterAll,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {deflateSync} from 'node:zlib';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {readChatAttachment} from '../../src/main/chat/chat-attachments';
import {CHAT_LIMITS} from '../../src/shared/chat-context';
vi.mock('node:child_process',async importOriginal=>{const actual=await importOriginal<typeof import('node:child_process')>();return {...actual,spawn:vi.fn(actual.spawn)};});
const roots:string[]=[];
async function fixture(){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-attachments-')));roots.push(root);return root;}
afterEach(async()=>{vi.useRealTimers();vi.mocked(spawn).mockClear();vi.restoreAllMocks();for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});});
it('reads chosen UTF-8 code as frozen material without the original path',async()=>{const root=await fixture(),file=path.join(root,'sample.ts');await fs.writeFile(file,'const message = "你好";\n');const material=await readChatAttachment(file);expect(material).toEqual({name:'sample.ts',mime:'text/plain',size:Buffer.byteLength('const message = "你好";\n'),text:'const message = "你好";\n'});expect(JSON.stringify(material)).not.toContain(root);});
let synthetic='';
beforeAll(async()=>{
 synthetic=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-attachment-synthetic-')));
 for(const [name,pages,text,encrypted] of [['text.pdf',1,'Synthetic PDF attachment',false],['scan.pdf',1,'',false],['encrypted.pdf',1,'Synthetic encrypted text',true],['pages.pdf',51,'Synthetic page',false],['long.pdf',1,'Synthetic lengthy text '.repeat(1500),false]] as const)await fs.writeFile(path.join(synthetic,name),pdf(pages,text,encrypted));
 await fs.copyFile(path.resolve('tests/fixtures/attachment-image.jpg'),path.join(synthetic,'image.jpg'));
});
afterAll(async()=>{if(synthetic)await fs.rm(synthetic,{recursive:true,force:true});});
function crc(bytes:Buffer){let value=0xffffffff;for(const byte of bytes){value^=byte;for(let bit=0;bit<8;bit++)value=(value>>>1)^(value&1?0xedb88320:0);}return (value^0xffffffff)>>>0;}
function chunk(name:string,bytes:Buffer){const type=Buffer.from(name),head=Buffer.alloc(4),tail=Buffer.alloc(4);head.writeUInt32BE(bytes.length);tail.writeUInt32BE(crc(Buffer.concat([type,bytes])));return Buffer.concat([head,type,bytes,tail]);}
function png(width:number,height:number,metadata=false){const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;const row=Buffer.alloc(Math.min(width*4+1,20000)),pixels=width*height<5000000?Buffer.alloc((width*4+1)*height):row;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),...(metadata?[chunk('tEXt',Buffer.from('Comment\0SYNTHETIC_METADATA_REMOVE'))]:[]),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);}
function pdf(pages:number,text:string,encrypted=false){const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids ['+Array.from({length:pages},(_,index)=>`${4+index*2} 0 R`).join(' ')+'] /Count '+pages+' >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];for(let index=0;index<pages;index++){objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300000 300] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5+index*2} 0 R >>`);const stream=text?'BT /F1 12 Tf 20 150 Td ('+text.replace(/[()\\]/g,'\\$&')+') Tj ET':'';objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);}if(encrypted)objects.push('<< /Filter /Standard /V 1 /R 2 /Length 40 /O <'+ '0'.repeat(64)+'> /U <'+'0'.repeat(64)+'> /P -4 >>');let value='%PDF-1.4\n',offsets=[0];for(let index=0;index<objects.length;index++){offsets.push(Buffer.byteLength(value));value+=`${index+1} 0 obj\n${objects[index]}\nendobj\n`;}const xref=Buffer.byteLength(value);value+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R ${encrypted?`/Encrypt ${objects.length} 0 R /ID [<00000000000000000000000000000000> <00000000000000000000000000000000>]`:''} >>\nstartxref\n${xref}\n%%EOF\n`;return value;}
function decoded(material:{dataUrl?:string}){return Buffer.from(material.dataUrl!.split(',')[1],'base64');}
it('normalizes PNG, resizes the long edge and removes source metadata',async()=>{const root=await fixture(),file=path.join(root,'image.png'),raw=png(3000,1,true);await fs.writeFile(file,raw);const material=await readChatAttachment(file),image=decoded(material);expect(material.mime).toBe('image/png');expect(material.size).toBe(raw.length);expect(image.readUInt32BE(16)).toBe(2048);expect(image.readUInt32BE(20)).toBe(1);expect(image.includes(Buffer.from('SYNTHETIC_METADATA_REMOVE'))).toBe(false);expect(image.length).toBeLessThanOrEqual(CHAT_LIMITS.imageBytes);});
it('normalizes JPEG to actual JPEG bytes without source EXIF',async()=>{const material=await readChatAttachment(path.join(synthetic,'image.jpg')),image=decoded(material);expect(material.mime).toBe('image/jpeg');expect(image.subarray(0,3)).toEqual(Buffer.from([255,216,255]));expect(image.includes(Buffer.from('SYNTHETIC_METADATA_REMOVE'))).toBe(false);});
it('normalizes a synthetic WebP to a static PNG',async()=>{const material=await readChatAttachment(path.resolve('tests/fixtures/attachment-image.webp'));expect(material.mime).toBe('image/png');expect(decoded(material).subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));});
it('extracts actual PDF text without returning source bytes or path',async()=>{const material=await readChatAttachment(path.join(synthetic,'text.pdf'));expect(material.mime).toBe('application/pdf');expect(material.text).toContain('Synthetic PDF attachment');expect(material.dataUrl).toBeUndefined();expect(JSON.stringify(material)).not.toContain(synthetic);});
it('extracts a standard PDF with a compressed content stream',async()=>{const material=await readChatAttachment(path.resolve('tests/fixtures/attachment-compressed.pdf'));expect(material.mime).toBe('application/pdf');expect(material.text).toContain('SYNTHETIC ROOT PDF');});
it.each([['scan.pdf','FILE'],['encrypted.pdf','FILE']])('rejects unsupported PDF %s with a recoverable safe error',async(name,code)=>{await expect(readChatAttachment(path.join(synthetic,name))).rejects.toMatchObject({code});try{await readChatAttachment(path.join(synthetic,name));}catch(error){expect(String(error)).not.toContain(synthetic);}});
it.each([['pages.pdf','Synthetic page'],['long.pdf','Synthetic lengthy text']])('extracts the first text of a paged PDF %s',async(name,section)=>{
 const material=await readChatAttachment(path.join(synthetic,name));
 expect(material.mime).toBe('application/pdf');
 expect(material.text).toContain(section);
 expect(material.text!.length).toBeLessThanOrEqual(CHAT_LIMITS.attachmentText);
 expect(JSON.stringify(material)).not.toContain(synthetic);
});
it('accepts a local text file beyond the inline budget',async()=>{
 const root=await fixture(),file=path.join(root,'large.txt');
 const text='first'+'x'.repeat(CHAT_LIMITS.attachmentText-4);
 await fs.writeFile(file,text);
 const material=await readChatAttachment(file);
 expect(material).toMatchObject({mime:'text/plain',size:CHAT_LIMITS.attachmentText+1});
 expect(material.text).toContain('first');
 expect(material.text!.length).toBeLessThanOrEqual(CHAT_LIMITS.attachmentText);
 expect(JSON.stringify(material)).not.toContain(root);
});
it('explains encrypted and image-only PDF failures separately',async()=>{await expect(readChatAttachment(path.join(synthetic,'encrypted.pdf'))).rejects.toThrow('加密');await expect(readChatAttachment(path.join(synthetic,'scan.pdf'))).rejects.toThrow('扫描件');});
it.each(['symlink','fifo','directory','device'])('rejects nonordinary input %s without blocking',async kind=>{const root=await fixture(),file=path.join(root,'file.txt');if(kind==='symlink'){await fs.writeFile(path.join(root,'real.txt'),'SYNTHETIC');await fs.symlink('real.txt',file);}else if(kind==='fifo')execFileSync('/usr/bin/mkfifo',[file]);else if(kind==='directory')await fs.mkdir(file);await expect(readChatAttachment(kind==='device'?'/dev/zero':file)).rejects.toMatchObject({code:'FILE'});});
it.each(['invalidUTF8','binary','unknown','fakePNG','disguisedPNG','fakePDF','largeBinary','pixelLimit','brokenImage'])('rejects invalid or oversized %s',async kind=>{const root=await fixture(),name=kind==='unknown'?'file.exe':kind==='fakePNG'||kind==='pixelLimit'||kind==='brokenImage'?'file.png':kind==='fakePDF'?'file.pdf':'file.txt',file=path.join(root,name);let bytes=kind==='invalidUTF8'?Buffer.from([0xc0,0x80]):kind==='binary'?Buffer.from('bad\0binary'):kind==='disguisedPNG'?png(1,1):kind==='pixelLimit'?png(40000001,1):kind==='brokenImage'?Buffer.from([137,80,78,71,13,10,26,10]):Buffer.from('Synthetic text');if(kind==='largeBinary'){const handle=await fs.open(file,'w');await handle.truncate(CHAT_LIMITS.fileBytes+1);await handle.close();}else await fs.writeFile(file,bytes);await expect(readChatAttachment(file)).rejects.toBeInstanceOf(Error);});
it('checks cancellation before disk access and while a helper child is running',async()=>{const root=await fixture(),file=path.join(root,'image.png');await fs.writeFile(file,png(3000,1));const before=new AbortController();before.abort();await expect(readChatAttachment(file,before.signal)).rejects.toMatchObject({code:'CANCELLED'});const during=new AbortController(),operation=readChatAttachment(file,during.signal);setTimeout(()=>during.abort(),5);await expect(operation).rejects.toMatchObject({code:'CANCELLED'});});
it('uses the opened file even when the selected path is replaced',async()=>{const root=await fixture(),file=path.join(root,'file.txt');await fs.writeFile(file,'OPENED_CONTENT');const original=fs.open.bind(fs);vi.spyOn(fs,'open').mockImplementationOnce((async(...args:Parameters<typeof fs.open>)=>{const handle=await original(...args);await fs.rename(file,path.join(root,'opened.txt'));await fs.writeFile(file,'REPLACEMENT_CONTENT');return handle;}) as typeof fs.open);expect((await readChatAttachment(file)).text).toBe('OPENED_CONTENT');expect(await fs.readFile(file,'utf8')).toBe('REPLACEMENT_CONTENT');});
function fakeChild(){const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn((_signal:string)=>{setImmediate(()=>child.emit('close',null));return true;})});return child;}
it('kills a stuck native child at the fixed timeout and waits for child exit',async()=>{const root=await fixture(),file=path.join(root,'image.png');await fs.writeFile(file,png(1,1));const child=fakeChild();let started!:()=>void;const ready=new Promise<void>(resolve=>started=resolve);vi.mocked(spawn).mockImplementationOnce((()=>{started();return child;}) as unknown as typeof spawn);vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});const operation=readChatAttachment(file),assertion=expect(operation).rejects.toMatchObject({code:'UNAVAILABLE'});await ready;await vi.advanceTimersByTimeAsync(20000);await assertion;expect(child.kill).toHaveBeenCalledWith('SIGTERM');});
it('bounds native output and returns only after terminating the child',async()=>{
 const root=await fixture(),file=path.join(root,'image.png');
 await fs.writeFile(file,png(1,1));
 const child=fakeChild(),closed=vi.fn();
 child.once('close',closed);
 vi.mocked(spawn).mockImplementationOnce((()=>{
  setImmediate(()=>child.stdout.write('x'.repeat(6*1024*1024+1)));
  return child;
 }) as unknown as typeof spawn);
 await expect(readChatAttachment(file)).rejects.toMatchObject({code:'LIMIT'});
 expect(child.kill).toHaveBeenCalledWith('SIGTERM');
 expect(closed).toHaveBeenCalledOnce();
 expect(spawn).toHaveBeenCalledOnce();
});
it('retries a reported inline image limit through the local thumbnail helper',async()=>{
 const root=await fixture(),file=path.join(root,'image.png'),bytes=png(1,1);
 await fs.writeFile(file,bytes);
 const child=fakeChild();
 vi.mocked(spawn).mockImplementationOnce((()=>{
  setImmediate(()=>{
   child.stdout.end(JSON.stringify({ok:false,code:'LIMIT'}));
   child.emit('close',1);
  });
  return child;
 }) as unknown as typeof spawn);
 await expect(readChatAttachment(file)).resolves.toMatchObject({mime:'image/png',size:bytes.length});
 expect(spawn).toHaveBeenNthCalledWith(2,expect.any(String),['--local','image',String(bytes.length),'0'],expect.any(Object));
 expect(child.kill).not.toHaveBeenCalled();
});
it('cancels a running child and waits for its close event',async()=>{const root=await fixture(),file=path.join(root,'image.png');await fs.writeFile(file,png(1,1));const controller=new AbortController(),child=fakeChild();vi.mocked(spawn).mockImplementationOnce((()=>{setImmediate(()=>controller.abort());return child;}) as unknown as typeof spawn);await expect(readChatAttachment(file,controller.signal)).rejects.toMatchObject({code:'CANCELLED'});expect(child.kill).toHaveBeenCalledWith('SIGTERM');});
