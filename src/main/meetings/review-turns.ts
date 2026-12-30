import {randomUUID} from 'node:crypto';
import type {MeetingTurn} from '../../shared/meeting-records';
import type {WordBoundary} from './align';
import type {VoiceSpan} from './speaker-review';

const unknown='未知发言人';
type Piece={source:MeetingTurn;startMs:number;endMs:number;from:number;to:number;voice?:number};

// Do not let a missed offline speaker erase a real distinction within the same
// recording section. Across pauses the streaming engine issues fresh IDs.
function undercounts(turns:MeetingTurn[],count:number,names:Record<string,string>,boundaries:Map<string,WordBoundary[]>){
  const speech=new Map<string,number>();
  for(const t of turns){
    if(t.kind==='gap')speech.clear();
    if(!boundaries.has(t.id)||t.kind!=='speech'||t.uncertain||t.speaker===unknown||
       t.original!==undefined||Object.hasOwn(names,t.speaker))continue;
    speech.set(t.speaker,(speech.get(t.speaker)??0)+t.endMs-t.startMs);
    if(speech.size>count&&[...speech.values()].filter(ms=>ms>=400).length>count)return true;
  }
  return false;
}

// Compare the audible part of each timed token, ignoring silence. Preserve
// live labels where nothing was heard and flag ambiguous simultaneous speech.
function voicesAt(spans:VoiceSpan[]){
  let first=0;
  return (start:number,end:number)=>{
    while(first<spans.length&&spans[first][1]<=start)first++;
    let total=0,overlap=0,covered=start,best=0,id=0;
    const votes=new Map<number,number>();
    for(let i=first;i<spans.length&&spans[i][0]<end;i++){
      const [a,b,voice]=spans[i];
      const from=Math.max(a,start),to=Math.min(b,end);
      if(to<=from)continue;
      const ms=to-from;
      overlap+=Math.max(0,Math.min(to,covered)-from);
      covered=Math.max(covered,to);
      total+=ms;
      const value=(votes.get(voice)??0)+ms;
      votes.set(voice,value);
      if(value>best){best=value;id=voice}
    }
    if(best<40)return;
    if(overlap>=.2*(total-overlap))return 0;
    return best>total*.65?id:undefined;
  };
}

// Keep the strongest match to each existing number, but never bind two
// different offline clusters to one live number or borrow a hand-edited name.
function labelsFor(pieces:Piece[],used:Set<string>,names:Record<string,string>){
  const support=new Map<number,Map<string,number>>();
  for(const {voice,source,startMs,endMs} of pieces){
    if(!voice)continue;
    if(!support.has(voice))support.set(voice,new Map());
    if(source.speaker===unknown||source.uncertain)continue;
    const votes=support.get(voice)!;
    votes.set(source.speaker,(votes.get(source.speaker)??0)+endMs-startMs);
  }
  const matches=[...support].flatMap(([voice,votes])=>[...votes].map(([label,ms])=>({voice,label,ms})));
  const labels=new Map<number,string>([[0,unknown]]);
  const stable=new Set<string>();
  const assigned=new Set(Object.keys(names));
  for(const {voice,label,ms} of matches.sort((a,b)=>b.ms-a.ms)){
    if(labels.has(voice)||assigned.has(label))continue;
    labels.set(voice,label);
    assigned.add(label);
    if(ms>=400)stable.add(label);
  }
  let next=1;
  for(const voice of support.keys()){
    if(labels.has(voice))continue;
    while(used.has('发言人 '+next)||assigned.has('发言人 '+next))next++;
    labels.set(voice,'发言人 '+next++);
  }
  return {labels,stable};
}

// Never rewrite a manual correction. Split only on known text boundaries, and
// leave the first ID in place for existing citations. No samples, embeddings
// or temporary word timings are attached to a stored turn.
export function reviewTurns(turns:MeetingTurn[],names:Record<string,string>,
    boundaries:Map<string,WordBoundary[]>,spans:VoiceSpan[],target:number):MeetingTurn[]{
  if(!spans.length)return turns;
  const count=new Set(spans.map(s=>s[2])).size;
  if((!target||target>count)&&undercounts(turns,count,names,boundaries))return turns;
  const voiceAt=voicesAt(spans);
  const pieces:Piece[]=[];
  for(const source of turns){
    const {startMs,endMs,text}=source;
    const cuts=boundaries.get(source.id);
    if(!cuts||source.kind!=='speech'||source.original!==undefined||Object.hasOwn(names,source.speaker)){
      pieces.push({source,startMs,endMs,from:0,to:text.length});continue;
    }
    let from=0,begin=startMs;
    for(const cut of [...cuts,{at:text.length,startMs:endMs}]){
      const end=cut.startMs;
      const voice=voiceAt(begin,cuts.length?Math.min(end,begin+380):end);
      const last=pieces.at(-1);
      if(last?.source===source&&last.voice===voice){last.to=cut.at;last.endMs=end}
      else pieces.push({source,startMs:begin,endMs:end,from,to:cut.at,voice});
      from=cut.at;begin=end;
    }
  }
  const {labels,stable}=labelsFor(pieces,new Set(turns.map(t=>t.speaker)),names);
  const result:MeetingTurn[]=[];
  for(const {source,startMs,endMs,from,to,voice} of pieces){
    const label=voice===undefined?undefined:labels.get(voice);
    // Two known speakers may disagree by a syllable at a boundary. Keep the
    // live decision there, while still admitting a newly discovered voice.
    const keep=label===undefined||(!source.uncertain&&stable.has(source.speaker)
      &&stable.has(label)&&endMs-startMs<400);
    const speaker=keep?source.speaker:label;
    const uncertain=keep?source.uncertain:voice===0;
    if(from===0&&to===source.text.length&&speaker===source.speaker&&!!uncertain===!!source.uncertain){
      result.push(source);continue;
    }
    const text=source.text.slice(from,to);
    const prev=result.at(-1);
    if(from&&prev?.speaker===speaker&&!!prev.uncertain===!!uncertain){
      prev.endMs=endMs;prev.text+=text;
    }else result.push({...source,id:from?randomUUID():source.id,text,startMs,endMs,speaker,uncertain});
  }
  return result.sort((a,b)=>a.startMs-b.startMs);
}
