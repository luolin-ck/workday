import type {Utterance} from './align';

type Job={result:Utterance;endMs:number;samples:Float32Array};

// Only prefer a known draft acronym if both surrounding words agree. Never
// autocorrect a different recognised acronym or a standalone name.
const technical=['API','MCP','SDK','SQL','LLM','GPU','CPU','RAG','HTTP','JSON','HTML','CSS','KPI','OKR'];
export function reconcileTerms(draft:string,sentence:string){
  const plain=draft.replace(/\s/g,'');
  return sentence.replace(/\bworkday\b/gi,'WorkDay').replace(/\b[A-Z]{3,4}\b/g,(term:string,pos:number,source:string)=>{
    if(technical.includes(term))return term;
    const left=source.slice(0,pos).trimEnd().slice(-2);
    const right=source.slice(pos+term.length).trimStart().slice(0,2);
    if(!/^\p{Script=Han}{4}$/u.test(left+right))return term;
    const matches=technical.filter(t=>t.length===term.length&&plain.includes(left+t+right)&&
      [...term].filter((c,i)=>c!==t[i]).length===1);
    return matches.length===1?matches[0]:term;
  });
}

// Long quiet edges can change the second pass. Preserve 100 ms either side,
// internal pauses, and the original, untrimmed clock used to identify speakers.
function speechWindow(samples:Float32Array){
  let peak=0;
  for(const sample of samples)peak=Math.max(peak,Math.abs(sample));
  const gate=Math.min(.001,peak*.01);
  let i=0,j=samples.length;
  while(i<j&&Math.abs(samples[i])<gate)i++;
  while(j>i&&Math.abs(samples[j-1])<gate)j--;
  return samples.slice(Math.max(0,i-1600),j+1600);
}

// Only one decode at a time on the offline recognizer. Keep live text flowing
// during inference, including words waiting for a previous sentence to finish.
export class SentencePass {
  private audio=new Float32Array(14*16000); // 12 s forced endpoint + encoder lookahead
  private count=0;
  private jobs:Job[]=[];
  private current='';
  private displayed='';
  private resumeInput?:()=>void;
  constructor(private decode:(samples:Float32Array)=>Promise<string>,private send:(event:unknown)=>void){}
  append(samples:Float32Array){
    this.audio.set(samples,this.count);
    this.count+=samples.length;
  }
  // A single reader can run much faster than live speech during startup replay.
  // Stop reading the pipe while a second sentence is waiting for the first.
  async waitForCapacity(){
    if(this.jobs.length>=2)await new Promise<void>(resolve=>{this.resumeInput=resolve});
  }
  private pending(){
    return [...this.jobs.map(j=>j.result.text),this.current].filter(Boolean).join(' ');
  }
  report(result:Utterance,final:boolean,endMs:number){
    this.current=final?'':result.text;
    if(final){
      if(this.count&&result.text.trim()){
        if(this.jobs.length>=3||this.jobs.reduce((n,j)=>n+j.samples.length,this.count)>26*16000)throw new Error('ASR backlog');
        this.jobs.push({result,endMs,samples:speechWindow(this.audio.subarray(0,this.count))});
        if(this.jobs.length===1)void this.process();
      }
      this.audio.fill(0,0,this.count);
      this.count=0;
    }
    const text=this.pending();
    if(text===this.displayed)return;
    this.displayed=text;
    this.send({final:false,result:{text},endMs});
  }
  private async process(){
    while(this.jobs.length){
      const {result,endMs,samples}=this.jobs[0];
      let refined:string;
      try{refined=reconcileTerms(result.text,await this.decode(samples))}
      catch(error){
        for(const job of this.jobs)job.samples.fill(0);
        this.audio.fill(0);
        throw error;
      }
      finally{samples.fill(0)}
      this.jobs.shift();
      this.resumeInput?.();
      this.resumeInput=undefined;
      this.displayed=this.pending();
      this.send({final:true,result,refined,endMs,next:this.displayed});
    }
  }
}
