import {it,expect} from 'vitest';
import {normalizeSnapshot,imageDataUrl} from '../../src/main/chat/chat-protocol';
import {withoutPlugin} from '../../src/renderer/chat/ContextPicker';
import {emptyContext} from '../../src/shared/types';
import {randomUUID,randomBytes} from 'node:crypto';
import {deflateSync} from 'node:zlib';
function crc(bytes:Buffer){let n=0xffffffff;for(const b of bytes){n^=b;for(let i=0;i<8;i++)n=(n>>>1)^(n&1?0xedb88320:0);}return(n^0xffffffff)>>>0;}
function chunk(name:string,bytes:Buffer){const type=Buffer.from(name),head=Buffer.alloc(4),tail=Buffer.alloc(4);head.writeUInt32BE(bytes.length);tail.writeUInt32BE(crc(Buffer.concat([type,bytes])));return Buffer.concat([head,type,bytes,tail]);}
function image(width:number,height:number){const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;return 'data:image/png;base64,'+Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(randomBytes((width*4+1)*height))),chunk('IEND',Buffer.alloc(0))]).toString('base64');}
it('accepts a real normalized image above the text budget without counting its base64 as prompt text',()=>{
 const url=image(200,200);expect(url.length).toBeGreaterThan(120000);expect(imageDataUrl(url)).toBeGreaterThan(0);
});
it('rejects oversized dimensions, external URLs, file URLs and SVG before a native turn',()=>{
 expect(()=>imageDataUrl(image(2049,1))).toThrow('尺寸');
 for(const url of ['https://remote.invalid/image.png','file:///secret.png','data:image/svg+xml;base64,PHN2Zy8+'])expect(()=>imageDataUrl(url)).toThrow();
});
it('normalizes snapshots rather than retaining unknown authority or unconsumed tokens',()=>{const result=normalizeSnapshot({context:{...emptyContext(),attachmentRefs:[{token:randomUUID(),name:'a.txt',mime:'text/plain',size:1}]},projectId:null,grant:'no',binding:{path:'no'},protocol:[{role:'user',content:'old text'}]});expect(result.context.attachmentRefs).toEqual([]);expect(result.grant).toBeUndefined();expect(result.binding).toBeUndefined();expect(result.protocol).toBeUndefined();});
it('removing a plugin removes only components it introduced, keeping the same server manual capability and independent Skill',()=>{const plugin=randomUUID(),server=randomUUID(),skill=randomUUID();const value={...emptyContext(),skillRef:{id:skill,version:1},mcpRefs:[{id:server,configVersion:1,capabilityNames:['manual','plugin']}],pluginRefs:[{id:plugin,version:1,skillId:null,mcpRefs:[{id:server,configVersion:1,capabilityNames:['plugin']}]}]};const next=withoutPlugin(value,plugin);expect(next.skillRef).toEqual(value.skillRef);expect(next.mcpRefs[0].capabilityNames).toEqual(['manual']);expect(next.pluginRefs).toEqual([]);});


it('preserves optional replacement links in normalized snapshots and rejects malformed IDs',()=>{const id=randomUUID();expect(normalizeSnapshot({replacesMessageId:id})).toEqual({replacesMessageId:id});expect(normalizeSnapshot({})).toEqual({});expect(()=>normalizeSnapshot({replacesMessageId:'invalid'})).toThrow('快照');});
