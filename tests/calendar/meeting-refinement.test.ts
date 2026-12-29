import {describe,it,expect} from 'vitest';
import {refineUtterance} from '../../src/main/meetings/refinement';
import {alignSpeech} from '../../src/main/meetings/align';

const draft={text:'用扣代写代码',tokens:['用','扣','代','写','代','码'],timestamps:[0,.2,.4,.6,.8,1],start_time:3};
describe('full sentence transcription',()=>{
  it('strips silence commands before matching words and retains their original anchor',()=>{
    const hello={text:'/sil HELLO /sil',tokens:['/','sil',' HE','LLO',' /sil'],timestamps:[0,.1,.8,.9,1.2],start_time:10};
    for(const s of ['/sil hello /sil/sil', '[sil] hello <sil>', 'hello']){
      const u=refineUtterance(hello,s,12000);
      expect(u.text).toBe('hello');
      expect(u.timestamps).toEqual([.8]);
    }
    expect(refineUtterance(hello,undefined,12000).text).toBe('HELLO');
    expect(refineUtterance(draft,'/sil/sil， /SIL。',4400).text).toBe('');
    expect(refineUtterance(draft,'请看/sil会议记录。',4400).text).toBe('请看会议记录。');
    for(const text of ['测试 /silk', '访问 https://a.io/sil', '路径 /sil/task', 'SIL 和 silence']){
      expect(refineUtterance(draft,text,4400).text).toBe(text);
    }
  });
  it('keeps the product name together, retaining anchors on both sides of a speaker change',()=>{
    const result=refineUtterance(draft,'用 Codex 写代码。',4400);
    expect(result.tokens.join('')).toBe('用 Codex 写代码。');
    expect(result.timestamps).toEqual([0,.2,.6,.8,1]);
    const parts=alignSpeech(result,[...Array(60).fill(1),...Array(80).fill(2)],300,4400);
    expect(parts.map(p=>[p.text.trim(),p.speaker])).toEqual([['用 Codex','发言人 1'],['写代码。','发言人 2']]);
  });
  it('shares a time window for inserted words and conserves the next anchor',()=>{
    const result=refineUtterance(draft,'用新的扣代写代码！',4400);
    expect(result.text).toBe('用新的扣代写代码！');
    expect(result.timestamps.slice(-5)).toEqual([.2,.4,.6,.8,1]);
    expect(result.timestamps).toEqual([...result.timestamps].sort((a,b)=>a-b));
  });
  it('preserves the correction but never guesses times if alignment is missing or corrupt',()=>{
    for(const timestamps of [[],[0,.2,.4,.6,.8,6],[0,.2,.4,.6,.8,.7]]){
      const result=refineUtterance({...draft,timestamps},'用 Codex 写代码。',4400);
      expect(result.text).toBe('用 Codex 写代码。');
      expect(result.timestamps).toEqual([]);
    }
  });
  it('preserves speech on blank, control-only or runaway output',()=>{
    for(const s of [undefined,'','。','<|im_end|>','谢谢'.repeat(50)])expect(refineUtterance(draft,s,4400)).toEqual(draft);
  });
  it('spreads a recovered phrase across the remaining audio instead of assigning it to the prior speaker',()=>{
    const result=refineUtterance({text:'安排连要',tokens:['安','排','连','要'],timestamps:[0,.2,.4,.6],start_time:0},
      '安排联调了。我想先验证多人',2300);
    const parts=alignSpeech(result,[...Array(65).fill(2),...Array(16).fill(0),...Array(149).fill(1)],0,2300);
    expect(parts.map(p=>[p.text,p.speaker])).toEqual([['安排联调了。','发言人 2'],['我想先验证多人','发言人 1']]);
  });
});
