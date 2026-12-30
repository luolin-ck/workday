import {expect,vi,it,describe} from 'vitest';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {createReview} from '../../src/main/meetings/speaker-review';
import {reviewTurns} from '../../src/main/meetings/review-turns';
import type {MeetingTurn} from '../../src/shared/meeting-records';

function fixture(){
  const proc=Object.assign(new EventEmitter(),{
    stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn()
  });
  const review=createReview(proc as unknown as ChildProcessWithoutNullStreams);
  proc.stdout.write('ready\n');
  const complete=(timeline:unknown)=>{
    proc.stdout.write(JSON.stringify(timeline)+'\n');
    proc.emit('close',0);
  };
  return {proc,review,complete};
}

describe('voice review transport',()=>{
  it('clears queued PCM on delivery, remaps pause padding to the meeting clock, accepts only anonymous times',async()=>{
    const {proc,review,complete}=fixture();
    const writes:Buffer[]=[];
    proc.stdin.on('data',b=>writes.push(b));
    review.write(Buffer.alloc(32000,41),0);
    review.pause();
    proc.stdout.write('paused\n');
    review.write(Buffer.alloc(32000,42),5000);
    await new Promise(r=>setImmediate(r));
    expect(writes.filter(x=>x.length>4)).toHaveLength(2);
    expect(writes.filter(x=>x.length>4).every(x=>x.every(n=>n===0))).toBe(true);
    const result=review.finish(2);
    complete([[50,900,1],[11100,11950,2]]);
    expect(await result).toEqual([[50,900,1],[5100,5950,2]]);
    expect(writes.at(-1)!.readUInt32LE()).toBe(0xffffffff-2);
    review.dispose();
  });
  it.each([[[0,900,1,0.2]],[[0,901,9]],[[0,9300,1]],[[0,-1,1]]])('rejects malformed results',async row=>{
    const {review,complete}=fixture();
    review.write(Buffer.alloc(32000),0);
    const promise=review.finish(0);
    complete([row]);
    await expect(promise).rejects.toThrow();
  });
  it('erases a blocked write on abort and bounds the backlog',async()=>{
    const {proc,review}=fixture();
    const pending:Buffer[]=[];
    proc.stdin.cork();
    review.write(Buffer.alloc(48000,19),0);
    proc.stdin.on('data',b=>pending.push(b));
    const result=review.finish(0);
    review.dispose();proc.stdin.uncork();
    await expect(result).rejects.toThrow();
    expect(pending.filter(b=>b.length>4).every(b=>b.every(n=>n===0))).toBe(true);
    expect(proc.kill).toHaveBeenCalledOnce();
    const stuck=fixture();stuck.proc.stdin.cork();
    for(let i=0;i<65;i++)stuck.review.write(Buffer.alloc(32000),0);
    expect(stuck.proc.kill).toHaveBeenCalledOnce();
    await expect(stuck.review.finish(0)).rejects.toThrow();
  });
  it('allows a long pause after the worker has acknowledged clearing the audio',async()=>{
    vi.useFakeTimers();
    try{
      const {proc,review,complete}=fixture();
      review.write(Buffer.alloc(32000,1),0);
      review.pause();
      proc.stdout.write('paus');proc.stdout.write('ed\n');
      await vi.advanceTimersByTimeAsync(120000);
      expect(proc.kill).not.toHaveBeenCalled();
      const result=review.finish(0);
      complete([[0,500,1]]);
      expect(await result).toEqual([[0,500,1]]);
    }finally{vi.useRealTimers()}
  });
  it('kills a stalled worker even if a pause is never resumed',async()=>{
    vi.useFakeTimers();
    try{
      const {proc,review}=fixture();
      review.write(Buffer.alloc(32000,1),0);
      review.pause();
      await vi.advanceTimersByTimeAsync(65000);
      expect(proc.kill).toHaveBeenCalledOnce();
    }finally{vi.useRealTimers()}
  });
  it('clears a timed-out worker and ignores a late result',async()=>{
    vi.useFakeTimers();
    try{
      const {proc,review,complete}=fixture();
      const result=expect(review.finish(0)).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(65000);
      complete([]);
      await result;
      expect(proc.kill).toHaveBeenCalledOnce();
    }finally{vi.useRealTimers()}
  });
});
describe('speaker correction',()=>{
  const t=(id:string,startMs:number,speaker='发言人 1'):MeetingTurn=>({id,startMs,endMs:startMs+1000,kind:'speech',text:'会前。会后',speaker});
  const words=[{at:3,startMs:500}];
  it('uses a repeated voice across pauses, preserving manual labels, edits and notes',()=>{
    const turns=[t('a',0),{...t('pause',1000),kind:'gap' as const},t('b',3000,'发言人 2'),{...t('c',4000),original:'用户编辑'},t('d',5000,'自定义'),{...t('e',6000),kind:'note' as const}];
    const reviewed=reviewTurns(turns,{'自定义':'小王'},new Map(turns.map(r=>[r.id,[]])),[[0,1000,2],[3000,4000,2],[4000,7000,1]],0);
    expect(reviewed[0].speaker).toEqual(reviewed[2].speaker);
    expect(reviewed.slice(3)).toEqual(turns.slice(3));
  });
  it('keeps established speakers when the second pass disagrees at a boundary or undercounts',()=>{
    const turns=[t('a',0),t('b',1000,'发言人 2'),t('c',2000,'发言人 3')];
    const index=new Map(turns.map(r=>[r.id,[{at:3,startMs:r.startMs+160}]]));
    expect(reviewTurns(turns,{},index,[[0,1160,1],[1160,2000,2],[2000,3000,3]],0)).toEqual(turns);
    expect(reviewTurns(turns,{},index,[[0,2000,1],[2000,3000,2]],0)).toEqual(turns);
  });
  it('looks at the whole sentence when it has no reliable token timings',()=>{
    const turns=[t('a',0),{...t('b',1000,'未知发言人'),uncertain:true,endMs:4000}];
    const index=new Map(turns.map(r=>[r.id,[]]));
    expect(reviewTurns(turns,{},index,[[0,1400,1],[1400,4000,2]],0)[1].speaker).toBe('发言人 2');
  });
  it('does not collapse a credible live distinction if the review heard only one voice',()=>{
    const turns=[t('a',0),t('b',1000,'发言人 2')];
    const index=new Map(turns.map(r=>[r.id,[]]));
    expect(reviewTurns(turns,{},index,[[0,2000,1]],0)).toEqual(turns);
    expect(new Set(reviewTurns(turns,{},index,[[0,2000,1]],1).map(t=>t.speaker)).size).toBe(1);
  });
  it('retains uncertain text on simultaneous speech and leaves unsupported gaps untouched',()=>{
    const turns=[t('a',0),t('b',1000)];
    const out=reviewTurns(turns,{},new Map([['a',words],['b',[]]]),[[0,1000,1],[500,1000,2]],0);
    expect(out.map(t=>t.text).join('')).toEqual(turns.map(t=>t.text).join(''));
    expect(out[1]).toMatchObject({speaker:'未知发言人',uncertain:true,text:'会后'});
    expect(out.at(-1)).toEqual(turns[1]);
  });
});
