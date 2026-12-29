import {describe,expect,it,vi} from 'vitest';
import {SentencePass,reconcileTerms} from '../../src/main/meetings/second-pass';
const utterance=(text:string)=>({text,tokens:[text],timestamps:[0],start_time:0});
describe('offline sentence queue',()=>{
  it('holds back replay during a slow correction and wipes the decoded sentence before allowing more input',async()=>{
    const release:((v:string)=>void)[]=[];
    const decode=vi.fn((_pcm:Float32Array)=>new Promise<string>(resolve=>release.push(resolve)));
    const pass=new SentencePass(decode,vi.fn());
    for(const i of [1,2]){
      pass.append(new Float32Array([i/10]));
      pass.report(utterance('测试'),true,i*500);
    }
    const writable=vi.fn();
    const waiting=pass.waitForCapacity().then(writable);
    await Promise.resolve();expect(writable).not.toHaveBeenCalled();
    release.shift()!('第一句');
    await waiting;
    expect(decode.mock.calls[0][0][0]).toBe(0);
    expect(writable).toHaveBeenCalledOnce();
    release.shift()!('第二句');
  });
  it('uses both passes and nearby text to resolve a one-letter technical abbreviation conflict',()=>{
    expect(reconcileTerms('接口通过 API调用记得检查 MCP服务','接口通过ATI调用，记得检查MCT服务。'))
      .toBe('接口通过API调用，记得检查MCP服务。');
    expect(reconcileTerms('接口通过 API调用','接口通过KPI调用')).toBe('接口通过KPI调用');
    expect(reconcileTerms('检查 MCP服务','更新MCT位置。')).toBe('更新MCT位置。');
    expect(reconcileTerms('检查 MCP服务','检查MCT油。')).toBe('检查MCT油。');
    expect(reconcileTerms('检查 MCP服务','检查CPU服务。')).toBe('检查CPU服务。');
  });
  it('keeps the next live words visible, emits in order and clears processed sound',async()=>{
    const output=vi.fn();
    const release:((v:string)=>void)[]=[];
    const decode=vi.fn((_pcm:Float32Array)=>new Promise<string>(resolve=>release.push(resolve)));
    const pass=new SentencePass(decode,output);
    pass.append(new Float32Array([.5,.5]));
    pass.report(utterance('草稿'),true,300);
    pass.append(new Float32Array([.25,.25]));
    pass.report(utterance('后面'),true,700);
    pass.report(utterance('说'),false,800);
    expect(output).toHaveBeenLastCalledWith(expect.objectContaining({final:false,result:{text:'草稿 后面 说'}}));
    expect(decode).toHaveBeenCalledTimes(1);
    expect([...decode.mock.calls[0][0]]).toEqual([.5,.5]);
    release.shift()!('打开Workday。');
    await new Promise(r=>setImmediate(r));
    expect(output).toHaveBeenLastCalledWith(expect.objectContaining({final:true,refined:'打开WorkDay。',next:'后面 说',endMs:300}));
    expect([...decode.mock.calls[0][0]]).toEqual([0,0]);
    expect([...decode.mock.calls[1][0]]).toEqual([.25,.25]);
    release.shift()!('后面');
    await new Promise(r=>setImmediate(r));
    expect(output).toHaveBeenLastCalledWith(expect.objectContaining({final:true,refined:'后面',next:'说',endMs:700}));
  });
  it('drops silent segments and ignores duplicate EOF without audio',async()=>{
    const decode=vi.fn(async(_pcm:Float32Array)=>'任务');
    const pass=new SentencePass(decode,vi.fn());
    pass.append(new Float32Array(16000));
    pass.report(utterance(''),true,1000);
    expect(decode).not.toHaveBeenCalled();
    pass.append(new Float32Array(50));
    pass.report(utterance('任务'),true,1004);
    pass.report(utterance('任务'),true,1004);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(decode.mock.calls[0][0]).toHaveLength(50);
  });
  it('limits leading and trailing quiet padding without removing internal pauses',()=>{
    const decode=vi.fn(async(_pcm:Float32Array)=>'测试');
    const pass=new SentencePass(decode,vi.fn());
    const audio=new Float32Array(50000);
    audio[16000]=.02;
    audio[32000]=.05;
    pass.append(audio);
    pass.report(utterance('测试'),true,3125);
    const clip=decode.mock.calls[0][0];
    expect(clip.length).toBeGreaterThan(16001);
    expect(clip.length).toBeLessThanOrEqual(19201);
    expect(clip.filter(n=>n>0)).toHaveLength(2);
  });
});
