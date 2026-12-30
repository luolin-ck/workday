import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import path from 'node:path';
import {AppError} from '../validation';

export type VoiceSpan=[number,number,number]; // start ms, end ms, anonymous cluster
export interface SpeakerReview {
  write(bytes:Buffer,offset:number):void;
  pause():void;
  finish(count:number):Promise<VoiceSpan[]>;
  dispose():void;
}
type Section={origin:number;offset:number;bytes:number};
const error=()=>new AppError('MEETING_ENGINE','发言人校正未完成，已保留实时结果。');
const header=(value:number)=>{const h=Buffer.alloc(4);h.writeUInt32LE(value);return h};

// Only time ranges and anonymous numbers cross back from the isolated process.
// Each new mic stream starts at a different *wall* time. The native analysis
// clock puts a 10 s guard after each section to separate padded model windows.
function timeline(output:string,sections:Section[]):VoiceSpan[]{
  const rows:unknown=JSON.parse(output);
  if(!Array.isArray(rows))throw error();
  const spans:VoiceSpan[]=[];
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==3||!row.every(Number.isSafeInteger))throw error();
    const [a,b,id]=row;
    if(a<0||a>=b||id<1||id>8)throw error();
    const section=sections.find(s=>a>=Math.floor(s.origin)&&b<=Math.floor(s.origin+s.bytes/32));
    if(!section)throw error();
    const shift=section.offset-Math.floor(section.origin);
    spans.push([a+shift,b+shift,id]);
  }
  return spans.sort((a,b)=>a[0]-b[0]);
}

export function createReview(child:ChildProcessWithoutNullStreams):SpeakerReview{
  const pending=new Set<Buffer>();
  const sections:Section[]=[];
  let queued=0,origin=0,section:Section|undefined;
  let output='',finishing=false,closed=false,disposed=false;
  let ready=false,pauses=0;
  let done:(success:boolean)=>void;
  const completion=new Promise<boolean>(resolve=>{done=resolve});
  const release=(copy:Buffer)=>{
    if(pending.delete(copy)){queued-=copy.length;copy.fill(0)}
  };
  function dispose(){
    if(disposed)return;
    disposed=true;
    clearTimeout(deadline);
    for(const copy of pending)release(copy);
    sections.length=0;
    section=undefined;
    output='';
    if(!closed)child.kill('SIGKILL');
    done(false);
  }
  // Never stall the recording if a second-pass model stalls or fails.
  let deadline=setTimeout(dispose,60000);
  child.on('error',dispose);
  child.stdin.on('error',dispose);
  child.stdout.on('error',dispose);
  child.stderr.resume();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',(chunk:string)=>{
    if(disposed)return;
    output+=chunk;
    if(output.length>4*1024*1024){dispose();return}
    if(!ready&&output.startsWith('ready\n')){ready=true;output=output.slice(6)}
    while(pauses&&output.startsWith('paused\n')){pauses--;output=output.slice(7)}
    if(!finishing&&ready&&!pauses)clearTimeout(deadline);
  });
  child.once('close',code=>{
    closed=true;
    if(code!==0||!finishing)dispose();
    else done(true);
  });
  return {
    write(bytes,offset){
      if(disposed||finishing||!bytes.length)return;
      if(queued+bytes.length>60000*32){dispose();return}
      if(!section){
        section={offset,origin,bytes:0};
        sections.push(section);
      }
      section.bytes+=bytes.length;
      // Capture clears its own buffer immediately after the two live workers
      // take it. This pipe owns its copy only until the write callback.
      const copy=Buffer.from(bytes);
      pending.add(copy);queued+=copy.length;
      child.stdin.write(header(bytes.length));
      child.stdin.write(copy,()=>release(copy));
    },
    pause(){
      if(!section||disposed||finishing)return;
      // A pause can last indefinitely. Do not leave a stalled process
      // holding the last block of audio until the user comes back.
      if(!pauses&&ready)deadline=setTimeout(dispose,60000);
      pauses++;
      child.stdin.write(header(0));
      origin+=Math.floor(section.bytes/2)/16+10000;
      section=undefined;
    },
    async finish(count){
      if(disposed||finishing)throw error();
      finishing=true;
      clearTimeout(deadline);
      deadline=setTimeout(dispose,60000);
      try{
        child.stdin.end(header(0xffffffff-count));
        if(!await completion||disposed||!ready||pauses)throw error();
        return timeline(output,sections);
      }finally{dispose()}
    },
    dispose
  };
}

export function launchReview(native:string,root:string){
  return createReview(spawn(path.join(native,'meeting-speakers'),[root,'--review'],{stdio:'pipe'}));
}

export async function probeReview(native:string,root:string,signal:AbortSignal){
  signal.throwIfAborted();
  const review=launchReview(native,root);
  signal.addEventListener('abort',review.dispose,{once:true});
  try{await review.finish(0)}
  catch{throw new AppError('MEETING_ENGINE','发言人校正模型启动失败，请重试。')}
  finally{signal.removeEventListener('abort',review.dispose);review.dispose()}
}
