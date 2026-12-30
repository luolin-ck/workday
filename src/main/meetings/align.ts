export interface Utterance {text:string; tokens:string[]; timestamps:number[]; start_time:number; trimmedSilence?:boolean}
export interface Speech {startMs:number;endMs:number;text:string;speaker:string;uncertain?:boolean}
export interface WordBoundary {at:number;startMs:number}

const unknown='未知发言人';
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});

// Keep the final text exactly as written. Punctuation, spaces and tokenizer word
// separators have no voice of their own, and repeated timestamps share one window.
function timedText(words:Utterance,base:number,endMs:number){
  const anchors:{startMs:number;text:string}[]=[];
  if(!words.tokens.length||words.timestamps.length!==words.tokens.length)return [];
  const chars=Array.from(words.text);
  let cursor=0,previous=base;
  for(const [i,token] of words.tokens.entries()){
    const startMs=base+Math.round(words.timestamps[i]*1000);
    if(!Number.isFinite(startMs)||startMs<previous||startMs>endMs)return [];
    previous=startMs;
    const key=token.replace(/[\s▁\p{P}]/gu,'');
    if(!key)continue;
    const begin=cursor;
    for(const letter of key){
      while(cursor<chars.length&&/[\s\p{P}]/u.test(chars[cursor]))cursor++;
      if(chars[cursor]?.toLowerCase()!==letter.toLowerCase())return [];
      cursor++;
    }
    while(cursor<chars.length&&/\p{P}/u.test(chars[cursor]))cursor++;
    const text=chars.slice(begin,cursor).join('');
    const last=anchors.at(-1);
    if(last?.startMs===startMs)last.text+=text;
    else anchors.push({startMs,text});
  }
  const rest=chars.slice(cursor).join('');
  if(!anchors.length||/[^\s\p{P}]/u.test(rest))return [];
  anchors[anchors.length-1].text+=rest;
  return anchors;
}

// A streaming word can be timestamped just as the voice stops. A forward
// window across the pause would put its final syllable on the next speaker.
function beforePause(frames:number[],from:number,until:number,begin:number){
  if(until-from<18||from<begin+8)return;
  let cut=from;
  if(frames[cut]===0){
    while(cut>begin&&cut>from-9&&frames[cut-1]===0)cut--;
  }else{
    while(cut<from+8&&frames[cut]>0)cut++;
  }
  if(Math.abs(cut-from)>8||cut<begin+8||cut+10>until)return;
  for(let i=cut;i<cut+10;i++)if(frames[i]!==0)return;
  const id=frames[cut-1];
  if(id<=0)return;
  for(let i=cut-8;i<cut;i++)if(frames[i]!==id)return;
  return '发言人 '+id;
}

// The native stream reports one speaker, silence (0) or overlap (-1) per 10 ms.
// Count overlap against *active* frames so trailing silence cannot hide crosstalk.
function speakerAt(frames:number[],offset:number,start:number,end:number,base:number){
  const from=Math.floor(start/10)-offset,until=Math.ceil(end/10)-offset;
  if(from<0||until>frames.length||end<=start)return unknown;
  const tail=beforePause(frames,from,until,Math.max(0,Math.ceil(base/10)-offset));
  if(tail)return tail;
  const counts=new Map<number,number>();
  let voices=0,overlap=0;
  for(let j=from;j<until;j++){
    const n=frames[j];
    if(n>0){counts.set(n,(counts.get(n)??0)+1);voices++}
    if(n===-1)overlap++;
  }
  if(overlap>=(voices+overlap)*0.2)return unknown;
  const minimum=Math.max(4,(until-from)*0.25);
  for(const [id,n] of counts)if(n>=minimum&&n>voices*0.65)return '发言人 '+id;
  return unknown;
}

// An A-B-A blip is only folded back if it cuts through a word. A standalone
// response such as “嗯” survives even if it is very brief.
function isFlicker(left:Speech,middle:Speech,right:Speech){
  if(left.uncertain||middle.uncertain||left.speaker!==right.speaker||
     left.endMs!==middle.startMs||middle.endMs!==right.startMs||
     middle.endMs-middle.startMs>120||left.endMs-left.startMs<80||right.endMs-right.startMs<80)return false;
  const words=segmenter.segment(left.text+middle.text+right.text);
  return [left.text.length,left.text.length+middle.text.length].some(i=>{
    const word=words.containing(i);
    return word?.isWordLike&&word.index<i;
  });
}

// A short word sometimes arrives after the voice has stopped. Only recover
// from a single, well-supported burst within this complete utterance.
function isolatedVoice(words:Utterance,frames:number[],offset:number,base:number,endMs:number,anchor:number):Speech|undefined{
  const from=Math.ceil(base/10)-offset,until=Math.floor(endMs/10)-offset;
  if(from<0||until>frames.length||!Number.isFinite(base))return;
  let first=-1,last=-1,id=0,active=0;
  for(let i=from;i<until;i++){
    const value=frames[i];
    if(value===0)continue;
    if(!(value>0)||(id&&value!==id)||(last>=0&&i-last>9))return;
    if(first<0)first=i;
    last=i;id=value;active++;
  }
  if(active<12||last-first>=150)return;
  const startMs=(offset+first)*10,stopMs=(offset+last+1)*10;
  // After removing a silence marker the only remaining timestamp may belong
  // to the noise. Otherwise do not reach across a long pause to find a speaker.
  if(!words.trimmedSilence&&(anchor<startMs-350||anchor>stopMs+350))return;
  return {startMs,endMs:stopMs,speaker:'发言人 '+id,text:words.text,uncertain:false};
}

// The recognizer timestamps restart after each endpoint, the diarizer clock does not.
export function alignSpeech(words:Utterance,frames:number[],offset:number,endMs:number,boundaries?:WordBoundary[]):Speech[]{
  if(!words.text.trim())return [];
  const base=Number.isFinite(words.start_time)?Math.max(0,Math.round(words.start_time*1000)):NaN;
  const anchors=timedText(words,base,endMs);
  if(!anchors.length)return [{text:words.text,startMs:Math.min(base||0,endMs),endMs,speaker:unknown,uncertain:true}];
  const parts:Speech[]=[];
  let at=0;
  for(const [i,{startMs,text}] of anchors.entries()){
    if(i)boundaries?.push({at,startMs});
    at+=text.length;
    const end=Math.min(anchors[i+1]?.startMs??endMs,startMs+380);
    const speaker=speakerAt(frames,offset,startMs,end,base);
    const last=parts.at(-1);
    if(last?.speaker===speaker){last.endMs=end;last.text+=text}
    else parts.push({startMs,endMs:end,speaker,text,uncertain:speaker===unknown});
  }
  if(parts.length===1&&parts[0].uncertain&&anchors.length<=3&&words.text.length<=20){
    const voice=isolatedVoice(words,frames,offset,base,endMs,anchors[0].startMs);
    if(voice)return [voice];
  }
  const result:Speech[]=[];
  for(const part of parts){
    const left=result.at(-2),middle=result.at(-1);
    if(left&&middle&&isFlicker(left,middle,part)){
      left.text+=middle.text+part.text;
      left.endMs=part.endMs;
      result.pop();
    }else result.push(part);
  }
  return result;
}
