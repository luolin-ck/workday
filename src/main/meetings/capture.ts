import {spawn,type ChildProcessWithoutNullStreams as Child} from 'node:child_process';
import {createInterface} from 'node:readline';
import path from 'node:path';
import {AppError} from '../validation';
import {alignSpeech,type Utterance,type Speech,type WordBoundary} from './align';
import {refineUtterance,speechText} from './refinement';

export interface CaptureEvents {
  ready(device:string):void;
  buffering?(waiting:boolean):void;
  level(n:number):void;
  partial(text:string):void;
  speech(part:Speech,boundaries?:WordBoundary[]):void;
  audio?(bytes:Buffer):void;
  error(reason:string):void;
}
export interface Capture {stop(graceful:boolean):Promise<void>}
type Launch=(kind:'asr'|'speaker'|'input')=>Child;
type CaptureOptions={verify:(signal:AbortSignal)=>Promise<void>;permission:()=>Promise<boolean>;launch:Launch};
const permissionHint='无法使用麦克风，请在「系统设置 → 隐私与安全性 → 麦克风」中允许 WorkDay。';
const failures:Record<string,string>={
  permission:permissionHint,deviceChanged:'输入设备已改变，收音已停止。',unavailable:'找不到可用的麦克风。',
  stalled:'没有收到麦克风信号。',overrun:'音频处理跟不上，已停止收音。',conversion:'无法处理当前输入格式。'
};
const workerError='本机语音处理意外停止，请检查会议转写包。';
const startupError='语音模型启动失败，请检查会议转写包或可用内存。';
const bytesPerMs=32; // 16 kHz mono, signed 16-bit
const maxPendingBytes=60000*bytesPerMs;

export function launcher(nativeDir:string,root:string):Launch{
  return kind=>{
    if(kind==='asr')return spawn(process.execPath,[path.join(__dirname,'asr-worker.js'),root],{
      env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:'pipe'
    });
    if(kind==='speaker')return spawn(path.join(nativeDir,'meeting-speakers'),[root],{stdio:'pipe'});
    return spawn(path.join(nativeDir,'meeting-input'),['--capture'],{stdio:'pipe'});
  };
}

function engines(launch:Launch,signal:AbortSignal,onError:(message:string)=>void,onLine:(kind:'asr'|'speaker',line:string)=>void){
  const processes:Child[]=[];
  const closed:Promise<void>[]=[];
  let draining=false,failed=false;
  function kill(){for(const p of processes)if(!p.killed)p.kill('SIGKILL')}
  const ready=Promise.all((['asr','speaker'] as const).map(kind=>new Promise<void>((resolve,reject)=>{
    const child=launch(kind);
    processes.push(child);
    let loaded=false;
    function fail(){
      failed=true;
      if(!loaded)reject(new AppError('MEETING_ENGINE',(kind==='asr'?'语音转写':'发言人识别')+'启动失败，请重试。'));
      if(!signal.aborted&&!draining)onError(loaded?workerError:startupError);
    }
    child.stderr.resume();
    child.on('error',fail);
    child.stdin.on('error',fail);
    closed.push(new Promise<void>(done=>child.once('close',code=>{
      if(!draining||code!==0)fail();
      done();
    })));
    createInterface({input:child.stdout}).on('line',line=>{
      if(signal.aborted)return;
      if(!loaded&&line==='ready'){loaded=true;resolve();return}
      try{if(loaded)onLine(kind,line);else fail()}catch{fail()}
    });
  })));
  const timeout=setTimeout(()=>{if(!signal.aborted){onError(startupError);kill()}},60000);
  const dispose=()=>{clearTimeout(timeout);kill()};
  signal.addEventListener('abort',dispose,{once:true});
  return {
    ready:ready.finally(()=>clearTimeout(timeout)),
    async feed(bytes:Buffer){
      // Neither pipe may retain the buffer when the caller wipes it.
      await Promise.all(processes.map(child=>new Promise<void>((resolve,reject)=>{
        child.stdin.write(bytes,error=>error?reject(error):resolve());
      })));
    },
    async drain(){
      draining=true;
      for(const child of processes)child.stdin.end();
      // A worker can exit while a descendant still holds its pipe. Do not
      // keep the meeting in 'finishing' waiting for a missing close event.
      let limit:NodeJS.Timeout|undefined;
      const timedOut=new Promise<never>((_,reject)=>{
        limit=setTimeout(()=>{reject(new Error(workerError));kill()},15000);
      });
      try{
        await Promise.race([Promise.all(closed),timedOut]);
        if(failed)throw new Error(workerError);
      }finally{clearTimeout(limit)}
    }
  };
}

// Installation checks the speech engines only, never the microphone.
export async function probeModels(launch:Launch,signal:AbortSignal){
  const stop=new AbortController();
  const combined=AbortSignal.any([signal,stop.signal]);
  combined.throwIfAborted();
  try{await engines(launch,combined,()=>stop.abort(),()=>{}).ready;combined.throwIfAborted()}
  finally{stop.abort()}
}

export function startCapture(options:CaptureOptions,events:CaptureEvents):Capture{
  const stop=new AbortController();
  const signal=stop.signal;
  let workers:ReturnType<typeof engines>|undefined,input:Child|undefined,stopped=false;
  let timer:NodeJS.Timeout|undefined,levelAt=0,ready=false;
  let transcribing:Promise<void>|undefined,loaded=false,buffering=false;
  // Own the pipe chunks until both engines have accepted them, including the
  // in-flight head. Never persist audio, overwrite the beginning or skip ahead.
  const pending:Buffer[]=[];
  let pendingBytes=0,sentBytes=0;
  let wake:(()=>void)|undefined;
  function clearAudio(){
    for(const bytes of pending)bytes.fill(0);
    pending.length=pendingBytes=0;
    wake?.();
  }
  signal.addEventListener('abort',clearAudio,{once:true});
  let offset=0;
  let interim='',displayed='';
  const frames:number[]=[];
  const waiting:{result:Utterance;endMs:number}[]=[];
  const flush=(force=false)=>{
    while(waiting.length&&(force||(offset+frames.length)*10>=waiting[0].endMs)){
      const line=waiting.shift()!;
      const cuts:WordBoundary[]=[];
      let at=0;
      for(const part of alignSpeech(line.result,frames,offset,line.endMs,cuts)){
        const next=at+part.text.length;
        if(events.audio)events.speech(part,cuts.filter(c=>c.at>at&&c.at<next&&
          c.startMs>part.startMs&&c.startMs<part.endMs).map(c=>({...c,at:c.at-at})));
        else events.speech(part);
        at=next;
      }
    }
    const text=[...waiting.map(item=>item.result.text),interim].filter(Boolean).join(' ');
    if(text!==displayed){events.partial(text);displayed=text}
    if(frames.length>3600)offset+=frames.splice(0,frames.length-3600).length;
  };
  async function close(graceful:boolean){
    if(stopped)return;
    stopped=true;
    clearTimeout(timer);
    if(input){
      const mic=input;
      mic.stdin.end('stop');
      const kill=setTimeout(()=>mic.kill('SIGKILL'),200);
      mic.once('close',()=>clearTimeout(kill));
    }
    wake?.();
    let deadline:NodeJS.Timeout|undefined;
    try{
      if(graceful&&ready&&transcribing){
        // A short meeting can end before the model is loaded. Stop input now,
        // then process the captured prefix before sending EOF to either worker.
        const interrupted=new Promise<never>((_,reject)=>{
          signal.addEventListener('abort',()=>reject(new Error(workerError)),{once:true});
        });
        deadline=setTimeout(()=>stop.abort(),60000);
        await Promise.race([transcribing,interrupted]);
        signal.throwIfAborted();
        clearTimeout(deadline);
        await workers?.drain();
      }
    }
    finally{
      clearTimeout(deadline);
      stop.abort();
      if(graceful)flush(true);
      frames.length=waiting.length=0;
    }
  }
  function fail(message:string){
    if(stopped)return;
    void close(false);
    events.error(message);
  }
  async function transcribe(){
    await options.verify(signal);
    signal.throwIfAborted();
    workers=engines(options.launch,signal,message=>{
      // A normal microphone close during finish is expected. A failed decoder
      // must still release queued samples and wake the pending finish.
      if(stopped)stop.abort();
      else fail(message);
    },(kind,line)=>{
      if(kind==='speaker'){
        const batch:number[]=JSON.parse(line);
        frames.push(...batch);
        wake?.();
      }else{
        const data:{final:boolean;result:Utterance;endMs:number;refined?:string;next?:string}=JSON.parse(line);
        if(data.final){
          const result=refineUtterance(data.result,data.refined,data.endMs);
          if(result.text.trim())waiting.push({result,endMs:data.endMs});
          interim=speechText(data.next??'');
        }
        else interim=speechText(data.result.text);
      }
      flush();
    });
    await workers.ready;
    loaded=true;
    while(!signal.aborted){
      if(!pending.length){
        if(stopped)break;
        if(buffering){buffering=false;events.buffering?.(false)}
      }
      // Bound the lead over speaker timestamps while catching up. A burst of
      // buffered input is not a live device overrun.
      const leadMs=sentBytes/bytesPerMs-(offset+frames.length)*10;
      if(!pending.length||!ready||leadMs>=10000){
        await new Promise<void>(resolve=>{wake=resolve});
        wake=undefined;
        continue;
      }
      const bytes=pending[0];
      events.audio?.(bytes);
      await workers.feed(bytes);
      bytes.fill(0);
      if(signal.aborted)break;
      sentBytes+=bytes.length;
      pendingBytes-=bytes.length;
      pending.shift();
    }
  }
  async function prepare(){
    if(!await options.permission()){fail(permissionHint);return}
    if(stopped)return;
    const mic=input=options.launch('input');
    const expired=()=>fail(failures.stalled);
    timer=setTimeout(expired,8000);
    mic.stdin.on('error',expired);
    mic.on('error',()=>fail(failures.unavailable));
    mic.on('close',expired);
    createInterface({input:mic.stderr}).on('line',line=>{
      if(stopped)return;
      // macOS audio services can also write diagnostics here. Never forward them.
      let msg:{type:string;code:string;device:string};
      try{msg=JSON.parse(line)}catch{return}
      if(msg.type==='error')fail(failures[msg.code]||failures.unavailable);
      if(msg.type==='ready'&&!ready){
        ready=true;
        events.ready(msg.device);
        if(!loaded&&!stopped){buffering=true;events.buffering?.(true)}
        wake?.();
      }
    });
    mic.stdout.on('data',(bytes:Buffer)=>{
      if(stopped){bytes.fill(0);return}
      if(ready){
        clearTimeout(timer);
        timer=setTimeout(expired,5000);
      }
      if(pendingBytes+bytes.length>maxPendingBytes){
        bytes.fill(0);fail(failures.overrun);return;
      }
      pending.push(bytes);
      pendingBytes+=bytes.length;
      wake?.();
      if(ready&&Date.now()-levelAt>=200){
        let peak=0;
        for(let i=0;i+1<bytes.length;i+=2)peak=Math.max(peak,Math.abs(bytes.readInt16LE(i)));
        events.level(Math.min(1,peak/12000));
        levelAt=Date.now();
      }
    });
    transcribing=transcribe();
    void transcribing.catch(()=>fail(loaded?workerError:startupError));
  }
  void prepare().catch(()=>fail(failures.unavailable));
  return {stop:close};
}
