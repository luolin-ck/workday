import {afterEach,expect,it,vi} from 'vitest';
import {createChatDeltaBuffer} from '../../src/renderer/chat/chat-delta-buffer';

function fixture() {
  let frame:FrameRequestCallback|undefined;
  vi.stubGlobal('requestAnimationFrame',(fn:FrameRequestCallback)=>{frame=fn;return 1;});
  vi.stubGlobal('cancelAnimationFrame',()=>{frame=undefined;});
  const commit=vi.fn(),buffer=createChatDeltaBuffer(commit);
  return {commit,buffer,paint(){const callback=frame;frame=undefined;callback?.(0);}};
}
afterEach(()=>vi.unstubAllGlobals());
it('retains the starting offset of a batch and flushes overlapping history replays separately',()=>{
  const {commit,buffer,paint}=fixture();
  buffer.append('one','A',0);buffer.append('one','B',1);buffer.append('one','C',2);
  buffer.append('one','BC',1);paint();
  expect(commit.mock.calls).toEqual([['one','A',0],['one','BC',1],['one','BC',1]]);
});
it('shows the first chunk immediately and combines further chunks before the next paint',()=>{
  const {commit,buffer,paint}=fixture();
  for(const chunk of ['a','b','c'])buffer.append('one',chunk);
  expect(commit.mock.calls).toEqual([['one','a',undefined]]);
  paint();
  expect(commit.mock.calls).toEqual([['one','a',undefined],['one','bc',undefined]]);
});
it('flushes in order at tool, history, and request boundaries and discards when leaving the chat',()=>{
  const {commit,buffer,paint}=fixture();
  buffer.append('one','a');buffer.append('one','b');buffer.flush();
  buffer.append('one','c');buffer.append('two','d');
  buffer.append('two','e');buffer.discard();paint();
  expect(commit.mock.calls).toEqual([['one','a',undefined],['one','b',undefined],['one','c',undefined],['two','d',undefined]]);
});
