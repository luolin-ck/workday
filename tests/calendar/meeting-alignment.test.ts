import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {alignSpeech,type Utterance} from '../../src/main/meetings/align';

function words(text:string,timestamps:number[],tokens=Array.from(text)):Utterance{
  return {text,tokens,timestamps,start_time:0};
}
const frames=(speaker:number,length:number):number[]=>Array(length).fill(speaker);
const jump=[...frames(1,10),...frames(2,10),...frames(1,10)];

describe('meeting speaker alignment',()=>{
  it('never borrows a voice from the preceding sentence when the new one starts with silence',()=>{
    const word={...words('hello',[.04],['hello']),start_time:1};
    const framesAtBoundary=[...frames(3,100),...frames(0,75)];
    expect(alignSpeech(word,framesAtBoundary,0,1750)[0]).toMatchObject({speaker:'未知发言人',uncertain:true});
  });
  it('recovers a late short word from its own isolated voice activity, including a rolling frame offset',()=>{
    const input={...words('hello',[.71],['hello']),start_time:20};
    const activity=[...frames(4,20),...frames(0,15),...frames(2,35),...frames(0,90)];
    expect(alignSpeech(input,activity,1980,21400)).toEqual([
      {text:'hello',speaker:'发言人 2',startMs:20150,endMs:20500,uncertain:false}
    ]);
    for(const evidence of [
      [...frames(2,18),...frames(-1,17)],
      [...frames(2,17),...frames(1,18)],
      [...frames(2,5),...frames(0,30)],
      [...frames(2,14),...frames(0,14),...frames(2,7)]
    ])expect(alignSpeech(input,[...frames(0,15),...evidence,...frames(0,90)],2000,21400)[0].uncertain).toBe(true);
    expect(alignSpeech(input,activity.slice(0,120),1980,21400)[0].uncertain).toBe(true);
    expect(alignSpeech(input,[...frames(2,20),...frames(0,140)],1980,21400)[0].uncertain).toBe(true);
  });
  it('uses the fast32 Core ML streaming shape in the native worker',()=>{
    const source=readFileSync(new URL('../../native/meeting-speakers-swift/Sources/MeetingSpeakers.swift',import.meta.url),'utf8');
    expect(source).toMatch(/let config = Nemotron3Config\.fast32\b/);
  });
  it('removes a single 100 ms speaker flicker inside uninterrupted speech',()=>{
    const parts=alignSpeech(words('可以的',[0,.1,.2]),jump,0,300);
    expect(parts).toEqual([{text:'可以的',startMs:0,endMs:300,speaker:'发言人 1',uncertain:false}]);
  });
  it('leaves a short reply, a clear change and a larger interruption intact',()=>{
    expect(alignSpeech(words('行嗯好',[0,.1,.2]),jump,0,300).map(p=>p.speaker))
      .toEqual(['发言人 1','发言人 2','发言人 1']);
    expect(alignSpeech(words('好。行。再说',[0,.1,.2],['好。','行。','再说']),jump,0,300).map(p=>p.text))
      .toEqual(['好。','行。','再说']);
    expect(alignSpeech(words('可以的',[0,.1,.4]),[...frames(1,10),...frames(2,30),...frames(1,10)],0,500).map(p=>p.speaker))
      .toEqual(['发言人 1','发言人 2','发言人 1']);
  });
  it('never fills an overlap or a silent gap using the surrounding speaker',()=>{
    for(const signal of [-1,0]){
      const parts=alignSpeech(words('可以的',[0,.1,.2]),[...frames(1,10),...frames(signal,10),...frames(1,10)],0,300);
      expect(parts[1]).toMatchObject({speaker:'未知发言人',text:'以',uncertain:true});
    }
  });
  it('ends the word on the near side of a pause even when the streaming timestamp comes late',()=>{
    const input=words('报告，下一项',[.05,.32,.68,.9,1.1],['报','告，','下','一','项']);
    const framesAtPause=[...frames(1,30),...frames(0,18),...frames(2,90)];
    expect(alignSpeech(input,framesAtPause,0,1380).map(p=>[p.text,p.speaker]))
      .toEqual([['报告，','发言人 1'],['下一项','发言人 2']]);
    const reply=words('行。继续',[.35,.63,.85],['行。','继','续']);
    expect(alignSpeech(reply,framesAtPause,0,1380)[0]).toMatchObject({text:'行。',speaker:'发言人 1'});
    const overlap=[...frames(1,30),...frames(-1,18),...frames(2,90)];
    expect(alignSpeech(input,overlap,0,1380)[1].speaker).toBe('未知发言人');
  });
  it('requires substantial, unambiguous support even if there is only one detected speaker',()=>{
    const input=words('好',[0]);
    for(const signal of [[1,...frames(0,37)],[...frames(1,5),...frames(0,33)],[...frames(1,12),...frames(-1,6),...frames(0,20)]]){
      expect(alignSpeech(input,signal,0,380)[0]).toMatchObject({speaker:'未知发言人',uncertain:true});
    }
  });
  it('preserves original spacing, case and punctuation in mixed language turns with reliable time anchors',()=>{
    const input={...words('打开 WorkDay。可以！',[0,.1,.2,.3,.4],['打开','▁WORK','DAY','可','以']),start_time:20};
    const original=[...frames(0,10),...frames(3,30),...frames(4,20)];
    const parts=alignSpeech(input,original,1990,20500);
    expect(parts).toEqual([
      {text:'打开 WorkDay。',speaker:'发言人 3',startMs:20000,endMs:20300,uncertain:false},
      {text:'可以！',speaker:'发言人 4',startMs:20300,endMs:20500,uncertain:false}
    ]);
  });
  it('groups refined tokens sharing an anchor and keeps punctuation out of a different turn',()=>{
    const input=words('同意，你呢？',[0,0,.1,.2,.3,.4]);
    const parts=alignSpeech(input,[...frames(2,20),...frames(1,20)],0,400);
    expect(parts.map(p=>[p.text,p.speaker])).toEqual([['同意，','发言人 2'],['你呢？','发言人 1']]);
  });
  it('does not claim a speaker for mismatched, untimed or missing segments',()=>{
    for(const input of [words('批准',[0,.1],['取','消']),words('走吧',[.1,0]),words('好',[]),words('算了',[0,NaN])]){
      expect(alignSpeech(input,frames(1,30),0,300)).toEqual([
        {text:input.text,speaker:'未知发言人',startMs:0,endMs:300,uncertain:true}
      ]);
    }
    expect(alignSpeech(words('缺失',[0,.1]),frames(1,10),50,200)[0].uncertain).toBe(true);
  });
});
