import {randomUUID} from 'node:crypto';
import type {MeetingCommand,MeetingRecord,MeetingTurn} from '../../shared/meeting-records';
import {requireThat} from '../validation';

type Correction=Extract<MeetingCommand,{type:'rename'|'revise'|'merge'|'split'}>;
const join=(a:string,b:string)=>a+(/[a-z0-9]$/i.test(a)&&/^[a-z0-9]/i.test(b)?' ':'')+b;
const graphemes=new Intl.Segmenter('zh',{granularity:'grapheme'});

// Commands are checked against the displayed version by the controller. Use stable
// turn IDs for references, even when editing the sentence boundaries.
export function correct(record:MeetingRecord,c:Correction){
  const changed:MeetingTurn[]=[],removed:string[]=[];
  const affected=new Set<string>();
  if(c.type==='rename'){
    for(const t of record.turns)if(t.speaker===c.speaker&&t.kind==='speech')affected.add(t.id);
    requireThat(affected.size&&c.speaker!=='未知发言人','请逐句指定未知发言人。');
    record.names={...record.names,[c.speaker]:c.name};
  }else{
    const index=record.turns.findIndex(t=>t.id===c.turnId);
    const t=record.turns[index];
    requireThat(t&&t.kind!=='gap','原句不存在。');
    if(t.kind==='speech')affected.add(t.id);
    changed.push(t);
    if(c.type==='revise'){
      if(c.speaker&&t.kind==='speech'){
        const key=Object.keys(record.names).find(k=>record.names[k]===c.speaker)
          ??record.turns.find(s=>s.speaker===c.speaker&&!record.names[s.speaker])?.speaker??randomUUID();
        record.names[key]=c.speaker;
        t.speaker=key;
      }
      t.original??=t.text;
      t.text=c.text;t.uncertain=false;
    }else{
      requireThat(record.endedAt&&t.kind==='speech','请在录制结束后调整发言分段。');
      if(c.type==='split'){
        const left=t.text.slice(0,c.at),right=t.text.slice(c.at);
        requireThat(left.trim()&&right.trim()&&graphemes.segment(t.text).containing(c.at)?.index===c.at,'请选择一句话中间的拆分位置。');
        const middle=Math.round(t.startMs+(t.endMs-t.startMs)*c.at/t.text.length);
        const next={...t,id:randomUUID(),startMs:middle,text:right,original:undefined};
        t.original??=t.text;
        t.text=left;t.endMs=middle;
        record.turns.splice(index+1,0,next);changed.push(next);
        for(const minute of record.minutes)minute.turnIds=minute.turnIds.flatMap(id=>id===t.id?[id,next.id]:[id]);
      }else{
        const next=record.turns[index+1];
        requireThat(next?.kind==='speech','只能合并相邻发言。');
        requireThat(t.text.length+next.text.length<10000,'这段发言过长，请分开保留。');
        t.original=join(t.original??t.text,next.original??next.text);
        t.text=join(t.text,next.text);t.endMs=Math.max(t.endMs,next.endMs);
        t.uncertain=t.uncertain||next.uncertain||t.speaker!==next.speaker;
        record.turns.splice(index+1,1);removed.push(next.id);
        for(const minute of record.minutes)minute.turnIds=[...new Set(minute.turnIds.map(id=>id===next.id?t.id:id))];
      }
    }
  }
  if(record.endedAt&&affected.size){
    record.minutesStale=true;
    for(const minute of record.minutes)if(minute.turnIds.some(id=>affected.has(id)))minute.stale=true;
  }
  return {changed,removed};
}
