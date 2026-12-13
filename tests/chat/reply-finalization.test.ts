import {expect,it} from 'vitest';
import {finishReply,type ReplyStream} from '../../src/shared/chat-stream';

it('keeps tool history without restoring an abandoned draft for an artifact-only response',()=>{
 const reply:ReplyStream={content:'draft',parts:[{type:'tool',id:'file'},{type:'text',text:'draft'}]};
 expect(finishReply(reply,'')).toEqual({content:'',parts:[{type:'tool',id:'file'}]});
});

it.each(['半句','旧稿','旧稿定稿'])('replaces an unfinished tail (%s) with the accepted answer exactly once',draft=>{
 const reply:ReplyStream={content:draft,parts:[
  {type:'text',text:'查阅文件。'},{type:'tool',id:'t'},
  {type:'text',text:draft},{type:'activity',activity:{kind:'compaction',id:'a',status:'running'}}
 ]};
 const result=finishReply(reply,'定稿');
 expect(result.content).toBe('定稿');
 expect(result.parts).toEqual([
  {type:'text',text:'查阅文件。'},{type:'tool',id:'t'},
  {type:'activity',activity:{kind:'compaction',id:'a',status:'ended'}},{type:'text',text:'定稿'}
 ]);
 expect(finishReply(result,'定稿')).toEqual(result);
});
