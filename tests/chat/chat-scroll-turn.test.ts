import {expect,it,vi} from 'vitest';
import {createChatTurnLookup} from '../../src/renderer/chat/chat-scroll-turn';

function fixture(count:number){
  let y=0,reads=0;
  const rows=Array.from({length:count},(_,i)=>({dataset:{messageId:String(i)},getBoundingClientRect(){reads++;return {top:i*180-y};}}));
  const query=vi.fn(()=>rows);
  const container={querySelectorAll:query,getElementsByClassName:query,getBoundingClientRect:()=>({top:0})} as unknown as HTMLElement;
  const lookup=createChatTurnLookup(container);
  return {rows,query,at:(offset:number)=>{y=offset;return lookup();},reads:()=>reads};
}
it('uses a single live list of turns and checks only the current neighbors during a continuous gesture',()=>{
  const f=fixture(1024);
  expect(f.at(72000)).toBe('400');
  const start=f.reads();
  for(let dy=0;dy<100;dy++)expect(f.at(72000+dy)).toBe('400');
  expect(f.query).toHaveBeenCalledTimes(1);
  expect(f.reads()-start).toBeLessThanOrEqual(200);
});
it('follows large jumps and updated layout in both directions, including an empty history',()=>{
  const f=fixture(1024);
  expect(f.at(180000)).toBe('1000');
  expect(f.at(148)).toBe('1');
  expect(f.at(147)).toBe('0');
  f.rows.shift();
  expect(f.at(-100)).toBe('1');
  f.rows.splice(0);
  expect(f.at(0)).toBeNull();
});
