import {describe,expect,it,vi} from 'vitest';
import {createFeedbackStore,createRuntimeCall,createSystemReporter,InputError,reportFailure} from '../../src/renderer/shared/feedback';

describe('operation feedback ownership',()=>{
 it('sends a short allowlisted system message and handles bridge rejection without recursion',async()=>{
  const notify=vi.fn().mockRejectedValue(new Error('bridge unavailable'));
  const report=createSystemReporter(notify);
  report('');report('   ');
  report('备份已保存。');report('备份已保存。');
  report('request failed: sk-synthetic-secret /private/synthetic-path');
  await Promise.resolve();await Promise.resolve();
  expect(notify.mock.calls).toEqual([[{message:'备份已保存。'}],[{message:'操作失败，请检查输入、连接或磁盘空间后重试。'}]]);
 });
 it('keeps field validation local and routes operational failures through the bound reporter',()=>{
  const local=vi.fn(),report=vi.fn();
  reportFailure(new InputError('请输入名称'),report,local);
  reportFailure(new SyntaxError('JSON 格式无效'),report,local);
  reportFailure(Object.assign(new Error('参数无效'),{code:'INVALID'}),report,local);
  expect(local).toHaveBeenCalledTimes(3);expect(report).not.toHaveBeenCalled();
  reportFailure(Object.assign(new Error('磁盘失败'),{code:'STORAGE'}),report,local);
  expect(report).toHaveBeenCalledWith('磁盘失败');
  reportFailure(new Error('聊天读取失败'),report,local,true);expect(local).toHaveBeenLastCalledWith('聊天读取失败');
 });
 it('retains an async result for A while B or a normal page is active, including after unsubscribe',async()=>{
  const feedback=createFeedbackStore(),reportA=feedback.reporter('chat:A'),reportB=feedback.reporter('chat:B');
  const listener=vi.fn(),unsubscribe=feedback.subscribe(listener);unsubscribe();
  await Promise.resolve();reportA('A 已完成');reportB('B 的提示');
  expect(feedback.get('chat:A')).toBe('A 已完成');expect(feedback.get('chat:B')).toBe('B 的提示');expect(listener).not.toHaveBeenCalled();
  feedback.clear('chat:A');expect(feedback.get('chat:A')).toBe('');expect(feedback.get('chat:B')).toBe('B 的提示');
 });
 it('moves only the creating draft to its conversation and keeps late callbacks and later drafts distinct',()=>{
  const f=createFeedbackStore(),home=f.reporter('draft:home'),project=f.reporter('draft:project');
  home('创建中');project('项目草稿');f.move('draft:home','chat:A');home('创建后返回');
  expect(f.get('chat:A')).toBe('创建后返回');expect(f.get('draft:project')).toBe('项目草稿');expect(f.get('draft:home')).toBe('');
  f.reporter('draft:home')('下一份草稿');home('旧回调');
  expect(f.get('draft:home')).toBe('下一份草稿');expect(f.get('chat:A')).toBe('旧回调');
 });
 it('bounds retained scopes and message size',()=>{
  const f=createFeedbackStore();for(let i=0;i<80;i++)f.reporter('chat:'+i)('x'.repeat(5000));
  expect(f.get('chat:0')).toBe('');expect(f.get('chat:79').length).toBeLessThanOrEqual(600);
 });
 it('binds post-commit refresh errors to the original reporter and still returns the committed value',async()=>{
  let done!:(value:unknown)=>void;
  const bridge={call:vi.fn(()=>new Promise(resolve=>{done=resolve;}))};
  const refresh=vi.fn().mockRejectedValue(new Error('private raw refresh error')),system=vi.fn(),f=createFeedbackStore();
  const call=createRuntimeCall(bridge as any,refresh,system),report=f.reporter('chat:A');
  const pending=call('tasks.restore',{id:'synthetic',expectedVersion:1},report);
  done({ok:true,value:{committed:true}});await expect(pending).resolves.toEqual({committed:true});
  expect(f.get('chat:A')).toBe('操作已提交，但界面刷新失败。请刷新页面，勿重复提交。');expect(f.get('chat:B')).toBe('');expect(system).not.toHaveBeenCalled();
 });
 it('preserves input error details while keeping the trusted error code for form handling',async()=>{
  const call=createRuntimeCall({call:async()=>({ok:false,error:{code:'INVALID',message:'请输入名称'}})} as any,vi.fn(),vi.fn());
  await expect(call('tasks.restore',{id:'synthetic',expectedVersion:1})).rejects.toMatchObject({code:'INVALID',message:'请输入名称（INVALID）'});
 });
});
