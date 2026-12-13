import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {captureLimits} from '../../src/shared/screenshots';
import {canCaptureChat,captureChat} from '../../src/renderer/screenshots/chat';

const toBlob=vi.hoisted(()=>vi.fn());
vi.mock('html-to-image',()=>({toBlob}));

// Unit tests exercise the boundary with html-to-image. The Electron fixture checks actual PNG pixels.
function transcript(width=708.5,height=5100){
  const message={id:'message-1'};
  return {
    checkVisibility:()=>true,querySelector:()=>message,
    innerText:'第一行\n最后一行',scrollTop:709,scrollHeight:height,clientHeight:533,
    getBoundingClientRect:()=>({width,height}),
  };
}
let contents:ReturnType<typeof transcript>[];
const bytes=new Uint8Array([137,80,78,71,13,10,26,10]);
beforeEach(()=>{
  contents=[transcript()];
  vi.stubGlobal('document',{querySelectorAll:()=>contents});
  vi.stubGlobal('getComputedStyle',()=>({getPropertyValue:(name:string)=>name==='--surface'?' #17191a ':''}));
  vi.stubGlobal('window',{devicePixelRatio:2});
  toBlob.mockReset().mockResolvedValue(new Blob([bytes],{type:'image/png'}));
});
afterEach(()=>vi.unstubAllGlobals());

describe('current chat PNG',()=>{
  it('uses only the visible transcript, with its full height, original scroll position and dark surface',async()=>{
    const active=contents[0];
    contents.unshift({...transcript(),checkVisibility:()=>false});
    expect(canCaptureChat()).toBe(true);
    expect(await captureChat()).toEqual(bytes);
    expect(toBlob).toHaveBeenCalledOnce();
    const [node,options]=toBlob.mock.calls[0];
    expect(node).toBe(active);
    expect(options).toMatchObject({width:741,height:5132,pixelRatio:2,backgroundColor:'#17191a',
      style:{boxSizing:'border-box',padding:'16px'},skipAutoScale:true,skipFonts:true});
    expect(active.scrollTop).toBe(709);
  });
  it('rejects absent, hidden or empty messages before rendering',async()=>{
    for(const items of [[],[{...transcript(),checkVisibility:()=>false}],[{...transcript(),querySelector:()=>null}],[transcript(0,0)]]){
      vi.stubGlobal('document',{querySelectorAll:()=>items});
      expect(canCaptureChat()).toBe(false);
      await expect(captureChat()).rejects.toThrow(/对话/);
    }
    expect(toBlob).not.toHaveBeenCalled();
  });
  it('rejects a transcript with only whitespace and no rendered image',async()=>{
    const empty={...transcript(),innerText:'  ',querySelector:(selector:string)=>selector==='img'?null:{}};
    vi.stubGlobal('document',{querySelectorAll:()=>[empty]});
    await expect(captureChat()).rejects.toThrow(/对话/);
    expect(toBlob).not.toHaveBeenCalled();
  });
  it('omits private controls, external assets and SVG image subtrees, leaving text and local raster images',async()=>{
    await captureChat();
    const {filter,fetchRequestInit,includeStyleProperties}=toBlob.mock.calls[0][1];
    expect(fetchRequestInit.signal.aborted).toBe(true);
    expect(includeStyleProperties.filter((key:string)=>key.startsWith('background'))).toEqual(['background-color']);
    const node=(localName:string,src='',srcset=false,child=false)=>({
      nodeType:1,localName,matches:(selector:string)=>selector.split(',').includes(localName),
      getAttribute:(name:string)=>name==='src'?src:null,hasAttribute:(name:string)=>name==='srcset'&&srcset,
      querySelector:()=>child?{}:null,
    });
    expect(filter({nodeType:3})).toBe(true);
    expect(filter(node('span'))).toBe(true);
    expect(filter(node('img','data:image/png;base64,abc'))).toBe(true);
    for(const tag of ['input','textarea','iframe','video','.composer','.chat-scroll-bottom','.message-actions']){
      expect(filter(node(tag)),tag).toBe(false);
    }
    for(const src of ['https://example.invalid/test.png','file:///private/image.png','data:image/svg+xml,<svg/>']){
      expect(filter(node('img',src))).toBe(false);
    }
    expect(filter(node('img','data:image/png;base64,abc',true))).toBe(false);
    expect(filter(node('svg','',false,true))).toBe(false);
  });
  it('retains the full image at one pixel per CSS pixel if Retina would exceed the budget',async()=>{
    contents=[transcript(800,20_000)];
    await captureChat();
    expect(toBlob.mock.calls[0][1]).toMatchObject({width:832,height:20_032,pixelRatio:1});
  });
  it.each([[8192,100],[200,30_000],[2000,16_001]])('rejects oversize %ix%i before allocating a canvas',async(width,height)=>{
    contents=[transcript(width,height)];
    await expect(captureChat()).rejects.toThrow(/过长|过大|超出/);
    expect(toBlob).not.toHaveBeenCalled();
  });
  it('checks the encoded byte cap before reading the blob, and explains rasterization failures',async()=>{
    const arrayBuffer=vi.fn();
    toBlob.mockResolvedValueOnce({size:captureLimits.bytes+1,arrayBuffer});
    await expect(captureChat()).rejects.toThrow(/64/);
    expect(arrayBuffer).not.toHaveBeenCalled();
    toBlob.mockResolvedValueOnce(null);
    await expect(captureChat()).rejects.toThrow(/截图/);
    toBlob.mockRejectedValueOnce(new Error('private-path'));
    await expect(captureChat()).rejects.toThrow(/^((?!private-path).)*截图/);
  });
  it('rechecks the selected chat after reading bytes and handles read failures locally',async()=>{
    toBlob.mockResolvedValueOnce({size:8,arrayBuffer:async()=>{contents=[transcript()];return bytes.buffer;}});
    await expect(captureChat()).rejects.toThrow(/切换|变化/);
    toBlob.mockResolvedValueOnce({size:8,arrayBuffer:async()=>{throw Error('file access failed');}});
    await expect(captureChat()).rejects.toThrow(/截图/);
  });
  it('discards a result if the user switches chats before encoding finishes',async()=>{
    toBlob.mockImplementationOnce(async()=>{contents=[transcript()];return new Blob([bytes]);});
    await expect(captureChat()).rejects.toThrow(/切换|变化/);
  });
});
