import {describe,it,vi,expect} from 'vitest';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {probeModels,startCapture} from '../../src/main/meetings/capture';

function fixture(permission=async()=>true,verify=async(_signal:AbortSignal)=>{},autoReady=true){
  const launch=vi.fn((kind:string)=>{
    const child=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill:vi.fn(()=>child.emit('close',null))
    });
    if(autoReady&&kind!=='input')queueMicrotask(()=>child.stdout.write('ready\n'));
    child.stdin.on('end',()=>child.emit('close',0));
    child.stdin.resume();
    return child as unknown as ChildProcessWithoutNullStreams;
  });
  const events={ready:vi.fn(),speech:vi.fn(),error:vi.fn(),level:vi.fn(),partial:vi.fn(),buffering:vi.fn()};
  const capture=startCapture({verify,permission,launch},events);
  const child=(kind:string)=>launch.mock.results[launch.mock.calls.findIndex(([name])=>kind===name)].value as EventEmitter & {stdout:PassThrough;stderr:PassThrough;stdin:PassThrough;kill:ReturnType<typeof vi.fn>};
  return {events,launch,capture,child};
}
describe('local-only speech pipeline',()=>{
 it('settles finish even if a stuck worker never acknowledges termination',async()=>{
   const f=fixture();
   await new Promise(r=>setImmediate(r));
   f.child('input').stderr.write('{"type":"ready","device":"模拟"}\n');
   const worker=f.child('asr');
   worker.stdin.removeAllListeners('end');
   worker.kill.mockImplementation(()=>true);
   vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
   try{
     let outcome='pending';
     const done=f.capture.stop(true).then(()=>{outcome='success'},()=>{outcome='failed'});
     await vi.advanceTimersByTimeAsync(15001);
     const atDeadline=outcome;
     worker.emit('close',1);
     await done;
     expect(worker.kill).toHaveBeenCalled();
     expect(atDeadline).toBe('failed');
   }finally{vi.useRealTimers()}
 });
 it('immediately rejects and wipes microphone bytes delivered after stop while earlier audio is still draining',async()=>{
   let unlock!:()=>void;
   const f=fixture(async()=>true,()=>new Promise<void>(resolve=>{unlock=resolve}));
   await new Promise(r=>setImmediate(r));
   const mic=f.child('input'),early=Buffer.alloc(1600,1),late=Buffer.alloc(1600,2);
   const audio=vi.fn((bytes:Buffer)=>bytes[0]);
   Object.assign(f.events,{audio});
   mic.stderr.write('{"type":"ready","device":"模拟"}\n');
   mic.stdout.write(early);
   const done=f.capture.stop(true);
   expect(mic.stdin.writableEnded).toBe(true);
   mic.stdout.write(late);
   expect(late.every(n=>n===0)).toBe(true);
   unlock();await done;
   expect(audio).toHaveBeenCalledOnce();
   expect(audio).toHaveReturnedWith(1);
   expect(early.every(n=>n===0)).toBe(true);
 });
 it('passes only verified PCM and ephemeral word boundaries to a meeting review',async()=>{
   const f=fixture();
   const review=vi.fn((bytes:Buffer)=>bytes[0]);
   Object.assign(f.events,{audio:review});
   await new Promise(r=>setImmediate(r));
   f.child('input').stderr.write('{"type":"ready","device":"测试"}\n');
   const audio=Buffer.alloc(32000,11);
   f.child('input').stdout.write(audio);
   await new Promise(r=>setImmediate(r));
   f.child('speaker').stdout.write(JSON.stringify(Array(100).fill(1))+'\n');
   f.child('asr').stdout.write(JSON.stringify({final:true,result:{text:'可以。好',tokens:['可','以','好'],timestamps:[0,.2,.6],start_time:0},endMs:1000})+'\n');
   await f.capture.stop(true);
   expect(review).toHaveReturnedWith(11);
   expect(audio.every(n=>n===0)).toBe(true);
   expect(f.events.speech).toHaveBeenCalledWith(expect.objectContaining({text:'可以。好'}),[{at:1,startMs:200},{at:3,startMs:600}]);
 });
 it('clears the queue if a worker fails during an early finish, even while stalled on speaker progress',async()=>{
   const f=fixture();
   await new Promise(r=>setImmediate(r));
   const mic=f.child('input'),speaker=f.child('speaker');
   mic.stderr.write('{"type":"ready","device":"测试"}\n');
   mic.stdout.write(Buffer.alloc(320000,1));
   const tail=Buffer.alloc(3200,2);
   mic.stdout.write(tail);
   await new Promise(r=>setImmediate(r));
   expect(tail[0]).toBe(2);
   const done=f.capture.stop(true);
   speaker.emit('close',1);
   const settled=done.then(()=>'resolved',()=>'rejected');
   await new Promise(r=>setImmediate(r));
   // Unblock a broken implementation so that no timer or child escapes the test.
   const cleared=tail.every(n=>n===0);
   speaker.stdout.write('[1]\n');
   expect(await settled).toBe('rejected');
   expect(cleared).toBe(true);
 });
 it('retains the audio until both workers finish writing and wipes it promptly afterwards',async()=>{
   const f=fixture();
   await new Promise(r=>setImmediate(r));
   const blocked=f.child('speaker').stdin;
   blocked.cork();
   const mic=f.child('input'),audio=Buffer.alloc(3200,7);
   mic.stderr.write('{"type":"ready","device":"测试"}\n');
   mic.stdout.write(audio);
   await new Promise(r=>setImmediate(r));
   expect(audio[0]).toBe(7);
   blocked.uncork();
   await new Promise(r=>setImmediate(r));
   expect(audio.every(n=>n===0)).toBe(true);
   await f.capture.stop(true);
 });
 it('starts metering before verification, replays in order to both engines and erases every owned buffer',async()=>{
   let verified!:()=>void;
   const f=fixture(undefined,()=>new Promise<void>(resolve=>{verified=resolve}),false);
   await new Promise(r=>setImmediate(r));
   expect(f.launch.mock.calls).toEqual([['input']]);
   const mic=f.child('input');
   mic.stderr.write('{"type":"ready","device":"外接"}\n');
   const first=Buffer.alloc(3200,1),second=Buffer.alloc(3200,2);
   mic.stdout.write(first);
   expect(f.events.ready).toHaveBeenCalledWith('外接');
   expect(f.events.buffering).toHaveBeenCalledWith(true);
   expect(f.events.level).toHaveBeenCalled();
   verified();await new Promise(r=>setImmediate(r));
   const received:number[][]=[[],[]];
   for(const [i,name] of ['asr','speaker'].entries())f.child(name).stdin.on('data',b=>received[i].push(b[0]));
   f.child('asr').stdout.write('ready\n');
   mic.stdout.write(second);
   expect(received).toEqual([[],[]]);
   f.child('speaker').stdout.write('ready\n');
   await vi.waitFor(()=>expect(f.events.buffering).toHaveBeenLastCalledWith(false));
   expect(received).toEqual([[1,2],[1,2]]);
   expect(first.every(n=>n===0)&&second.every(n=>n===0)).toBe(true);
   const live=Buffer.alloc(3200,3);
   mic.stdout.write(live);await f.capture.stop(true);
   expect(received).toEqual([[1,2,3],[1,2,3]]);
   expect(live.every(n=>n===0)).toBe(true);
   expect(f.events.error).not.toHaveBeenCalled();
 });
 it('stops the mic at once but completes the opening words if finish precedes model readiness',async()=>{
   const f=fixture(undefined,undefined,false);
   await new Promise(r=>setImmediate(r));
   expect(f.launch).toHaveBeenCalledWith('input');
   const mic=f.child('input'),audio=Buffer.alloc(8000,9);
   mic.stderr.write('{"type":"ready","device":"测试"}\n');
   mic.stdout.write(audio);
   const done=f.capture.stop(true);
   expect(mic.stdin.writableEnded).toBe(true);
   const asr=f.child('asr'),speaker=f.child('speaker');
   asr.stdin.once('data',()=>asr.stdout.write(JSON.stringify({final:true,result:{text:'开场',timestamps:[0],start_time:0,tokens:['开场']},endMs:250})+'\n'));
   speaker.stdin.once('data',()=>speaker.stdout.write(JSON.stringify(Array(25).fill(1))+'\n'));
   asr.stdout.write('ready\n');speaker.stdout.write('ready\n');
   await done;
   expect(f.events.speech).toHaveBeenCalledWith(expect.objectContaining({text:'开场',startMs:0}));
   expect(audio.every(n=>n===0)).toBe(true);
 });
 it.each(['pause','failure','overflow'])('erases startup PCM on %s and never passes it to a later worker',async(reason)=>{
   let accept!:()=>void,deny!:(e:Error)=>void;
   const f=fixture(undefined,()=>new Promise<void>((resolve,reject)=>{accept=resolve;deny=reject}));
   await new Promise(r=>setImmediate(r));
   expect(f.launch.mock.calls).toEqual([['input']]);
   const mic=f.child('input'),bytes=Buffer.alloc(32000,5);
   mic.stderr.write('{"type":"ready","device":"测试"}\n');
   mic.stdout.write(bytes);
   if(reason==='pause')await f.capture.stop(false);
   if(reason==='failure')deny(new Error('private path'));
   if(reason==='overflow'){
     const overflow=Buffer.alloc(60*32000,9);
     mic.stdout.write(overflow);
     expect(overflow.every(n=>n===0)).toBe(true);
   }
   accept();await new Promise(r=>setImmediate(r));
   expect(mic.stdin.writableEnded).toBe(true);
   expect(bytes.every(n=>n===0)).toBe(true);
   expect(f.launch.mock.calls).toEqual([['input']]);
   expect(f.events.error).toHaveBeenCalledTimes(reason==='pause'?0:1);
   expect(f.events.speech).not.toHaveBeenCalled();
 });
 it('clears a suppressed sentence without losing the next partial on pause',async()=>{
   const f=fixture();
   await vi.waitFor(()=>expect(f.launch).toHaveBeenCalledTimes(3));
   const write=(data:object)=>f.child('asr').stdout.write(JSON.stringify(data)+'\n');
   write({final:false,result:{text:'hello /sil /sil'}});
   expect(f.events.partial).toHaveBeenLastCalledWith('hello');
   write({final:true,result:{text:'hello',tokens:['hello'],timestamps:[.12],start_time:0},
     endMs:400,refined:'/sil',next:'/sil 下一句 /sil'});
   await f.capture.stop(false);
   expect(f.events.partial).toHaveBeenLastCalledWith('下一句');
   expect(f.events.speech).not.toHaveBeenCalled();
 });
 it('does not show or commit silence markers, even while waiting for the speaker or stopping',async()=>{
   const f=fixture();
   await vi.waitFor(()=>expect(f.launch).toHaveBeenCalledTimes(3));
   const write=(data:object)=>f.child('asr').stdout.write(JSON.stringify(data)+'\n');
   const result={text:'噪音',tokens:['噪','音'],timestamps:[.1,.25],start_time:0};
   write({final:false,result:{text:'/sil /sil'}});
   expect(f.events.partial).not.toHaveBeenCalled();
   write({final:false,result:{text:'噪音'}});
   write({final:true,result,endMs:1300,refined:'/sil /sil。',next:'/sil'});
   expect(f.events.partial).toHaveBeenLastCalledWith('');
   write({final:true,result:{...result,start_time:1.3},endMs:3000,refined:'/sil hello /sil /sil',next:'下一句 /sil'});
   expect(f.events.partial).toHaveBeenLastCalledWith('hello 下一句');
   f.child('speaker').stdout.write(JSON.stringify([...Array(195).fill(0),...Array(45).fill(3),...Array(60).fill(0)])+'\n');
   await f.capture.stop(true);
   expect(f.events.speech).toHaveBeenCalledTimes(1);
   expect(f.events.speech).toHaveBeenCalledWith(expect.objectContaining({text:'hello',speaker:'发言人 3',startMs:1950,endMs:2400}));
   expect(f.events.partial).toHaveBeenLastCalledWith('下一句');
 });
 it.each([['asr','语音转写'],['speaker','发言人识别']])('identifies a failed %s startup without exposing stderr',async(broken,label)=>{
  const launch=vi.fn((kind:string)=>{
   const child=Object.assign(new EventEmitter(),{
    stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    kill:()=>child.emit('close',null)
   });
   queueMicrotask(()=>{
    if(kind===broken){child.stderr.write('private path');child.emit('close',1)}
    else child.stdout.write('ready\n');
   });
   return child as unknown as ChildProcessWithoutNullStreams;
  });
  await expect(probeModels(launch,new AbortController().signal)).rejects.toMatchObject({message:label+'启动失败，请重试。'});
  expect(launch.mock.calls.map(([kind])=>kind)).toEqual(['asr','speaker']);
 });
 it('does not launch the input helper when permission is denied',async()=>{
  const f=fixture(async()=>false);
  await vi.waitFor(()=>expect(f.events.error).toHaveBeenCalledWith(expect.stringContaining('麦克风')));
  expect(f.launch).not.toHaveBeenCalled();
 });
 it('keeps the text visible while waiting for the last speaker frames',async()=>{
   const f=fixture();
   await vi.waitFor(()=>expect(f.launch).toHaveBeenCalledTimes(3));
   f.child('input').stderr.write('{"type":"ready","device":"测试"}\n');
   f.child('asr').stdout.write(JSON.stringify({final:true,result:{text:'结束前',timestamps:[0],start_time:0,tokens:['结束前']},endMs:100})+'\n');
   f.child('asr').stdout.write(JSON.stringify({final:false,result:{text:'一句'},endMs:200})+'\n');
   await f.capture.stop(false);
   expect(f.events.partial).toHaveBeenLastCalledWith('结束前 一句');
 });
 it('commits only the corrected sentence and keeps the next draft while speaker labels catch up',async()=>{
   const f=fixture();
   await vi.waitFor(()=>expect(f.launch).toHaveBeenCalledTimes(3));
   f.child('input').stderr.write('{"type":"ready","device":"测试"}\n');
   const result={text:'工作留',tokens:['工','作','留'],timestamps:[0,0.2,0.4],start_time:0};
   f.child('asr').stdout.write(JSON.stringify({final:true,result,endMs:650,refined:'工作流。',next:'下一句'})+'\n');
   expect(f.events.partial).toHaveBeenLastCalledWith('工作流。 下一句');
   f.child('speaker').stdout.write(JSON.stringify(Array(65).fill(1))+'\n');
   expect(f.events.speech).toHaveBeenCalledTimes(1);
   expect(f.events.speech).toHaveBeenCalledWith(expect.objectContaining({text:'工作流。',speaker:'发言人 1'}));
   expect(f.events.partial).toHaveBeenLastCalledWith('下一句');
   await f.capture.stop(false);
 });
 it('never opens a microphone after cancellation of a pending consent',async()=>{
   let allow!:(v:boolean)=>void;
   const f=fixture(()=>new Promise(r=>{allow=r}));
   await vi.waitFor(()=>expect(allow).toBeTypeOf('function'));
   await f.capture.stop(false);
   allow(true);await new Promise(r=>setImmediate(r));
   expect(f.launch).not.toHaveBeenCalled();
   expect(f.events.ready).not.toHaveBeenCalled();
 });
 it('recognizes only after native readiness, then drains outstanding speaker frames at finish',async()=>{
   const f=fixture();
   await vi.waitFor(()=>expect(f.launch).toHaveBeenCalledTimes(3));
   const asr=f.child('asr'),speaker=f.child('speaker'),input=f.child('input');
   expect(f.events.ready).not.toHaveBeenCalled();
   input.stderr.write('{"type":"ready","device":"外接"}\n');
   input.stdout.write(Buffer.alloc(8000,5));
   expect(f.events.ready).toHaveBeenCalledWith('外接');
   asr.stdout.write(JSON.stringify({final:true,result:{text:'是',timestamps:[0],start_time:0,tokens:['是']},endMs:250})+'\n');
   expect(f.events.speech).not.toHaveBeenCalled();
   speaker.stdout.write(JSON.stringify(Array(25).fill(2))+'\n');
   await f.capture.stop(true);
   expect(f.events.speech).toHaveBeenCalledWith(expect.objectContaining({text:'是',speaker:'发言人 2'}));
   expect(input.stdin.writableEnded).toBe(true);
   expect(f.events.error).not.toHaveBeenCalled();
 });
 it('surfaces a device switch and stops both workers',async()=>{
   const f=fixture();
   await vi.waitFor(()=>expect(f.launch).toHaveBeenCalledTimes(3));
   f.child('input').stderr.write('{"type":"error","code":"deviceChanged"}\n');
   expect(f.events.error).toHaveBeenCalledWith(expect.stringContaining('改变'));
   expect(f.child('asr').kill).toHaveBeenCalled();
   expect(f.child('speaker').kill).toHaveBeenCalled();
 });
});
