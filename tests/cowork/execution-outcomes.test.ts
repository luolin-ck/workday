import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../../src/main/storage/store';
import {emptyContext,type Message} from '../../src/shared/types';
import {fixture as serviceFixture} from '../fixtures/chat-service';
import {settledRequest} from '../fixtures/request-completion';
import {builtinHarnesses} from '../../src/main/cowork/harness-validator';
import {inferDeliverable} from '../../src/main/cowork/delivery-intent';
import {WorkCoordinator,type WorkHost} from '../../src/main/cowork/work-coordinator';
import {askTool,askUser} from '../../src/main/cowork/work-question';
import type {ModelTurnInput,RuntimeTool,RuntimeToolCall} from '../../src/main/cowork/runtime-contracts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
const plan=JSON.stringify({steps:['核对数据','交付总结']});
const evidence=JSON.stringify({status:'completed',result:'已复核'});
const blocked=JSON.stringify({status:'blocked',reason:'需要补充区域'});
const write={name:'workday_artifact_write',effect:'artifact',description:'write file',parameters:{type:'object'}} as const;
const html='<!doctype html><html><body>示例</body></html>';
type Reply=string|{name:string;args?:Record<string,unknown>};
async function reply(input:ModelTurnInput,id:string,item?:Reply){
 if(!item)throw Error('Unexpected model turn');
 if(typeof item==='string'){
  await input.onDelta?.(item);
  return {text:item,calls:[],nativeOutput:[{role:'assistant',content:item}]};
 }
 const call={name:item.name,arguments:JSON.stringify(item.args??{})};
 const native=input.route.protocol==='responses'?{type:'function_call',call_id:id,...call}:
  {role:'assistant',content:null,tool_calls:[{id,type:'function',function:call}]};
 return {text:'',calls:[{id,...call}],nativeOutput:[native]};
}
async function fixture(goal:string,locked=false){
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'wd-delivery-')));
 const store=await Store.open(path.join(dir,'test.sqlite'));
 cleanup.push(async()=>{store.close();await fs.rm(dir,{recursive:true,force:true});});
 const coordinator=new WorkCoordinator(store,dir,()=>{});
 const standard=builtinHarnesses()[0],v=standard.versions.at(-1)!;
 const {id}=await store.transaction(()=>coordinator.create({
  conversationId:'c',requestId:'r',userMessageId:'u',assistantMessageId:'a',goal,model:{sourceId:'source',modelId:'model'},projectId:null,sourceVersion:1,
  ...(locked?{deliverable:{format:'answer' as const,required:false}}:{}),
  harness:{ref:{id:standard.id,version:v.version,hash:v.hash},graph:v.graph,name:standard.name}
 },()=>({configVersion:1})));
 const work=()=>coordinator.get(id);
 const calls:ModelTurnInput[]=[],script:Reply[]=[];
 const tools:RuntimeTool[]=[write,askTool,...['workday_time','workday_meeting_create'].map((name,i)=>({name,parameters:{type:'object'},description:'fixture',effect:i?'external' as const:'read' as const}))];
 const execute=vi.fn(async(call:RuntimeToolCall,args:Record<string,unknown>)=>{
  if(call.name===askTool.name)askUser(args);
  if(call.name===write.name)return JSON.stringify({artifact:await coordinator.write(id,{name:String(args.name),content:String(args.content)})});
  return '{}';
 });
 const reset=vi.fn(async()=>{});
 const host:WorkHost={
  authorize:async()=>{},resolve:()=>({baseUrl:'',secret:''}),instructions:'测试',tools,execute,
  messages:[{role:'user',content:[{type:'text',text:goal}]}],onDelta:async()=>{},onRejectedDraft:reset,
  runModel:async input=>{
   calls.push(input);
   return reply(input,'call-'+calls.length,script.shift());
  }
 };
 const run=(...replies:Reply[])=>{script.push(...replies);return coordinator.run(id,new AbortController().signal,host);};
 return {coordinator,id,work,calls,run,execute,reset,host};
}

it.each([
 ['不要生成 HTML 文件，只回答一句话','answer'],
 ['不用生成 Markdown 文档，直接回答','answer'],
 ['解释这句话的含义：「生成 HTML 文件」','answer'],
 ['解释如何生成 HTML 文件','answer'],
 ['翻译下面内容：生成 HTML 文件','answer'],
 ['摘要：\n```\ngenerate Markdown\n```','answer'],
 ['Do not generate an HTML file. Just answer.','answer'],
 ['创建 HTML 页面，不用生成 Markdown 文件','html'],
 ['不要 HTML，改成 Markdown 文件','markdown'],
 ['请生成 `report.md`','markdown'],
 ['请生成 HTML 文件介绍周报功能','html'],
 ['生成介绍如何验收的 Markdown 文档','markdown'],
 ['如何解释“HTML 文件”或生成 HTML 页面？','answer'],
 ['介绍生成 HTML 文件的方法','answer'],
 ['查看 report.html 文件的内容','answer'],
 ['解释如何生成 HTML 文件，然后生成 Markdown 文档','markdown'],
 ['帮我写一份网页文案','answer'],
 ['写三版用于登录页面的按钮文字','answer'],
 ['写几句介绍 HTML 文件格式的文案','answer'],
 ['输出 Markdown 格式的广告语','answer'],
 ['改写这段页面文案：生成网页','answer'],
 ['不要给我一个新的 HTML 文件','answer'],
 ['我有一个 HTML 文件，能否给点建议？','answer'],
 ['写网页文案，保存为 HTML 文件','html'],
 ['生成用于展示文案的 HTML 文件','html'],
 ['请生成网页预览','html'],
 ['生成一个带有标题的页面','html'],
 ['写一篇讲解 HTML 的文案，保存为 README.md','markdown'],
 ['不要联网，给我一个新的 HTML','html'],
 ['生成 HTML 文件，算了，改为纯文字','answer']
])('checks only requested formats for %s',(goal,format)=>{
 expect(inferDeliverable(goal)).toEqual({format,required:format!=='answer'});
});
it('updates explicit format changes on steering while preserving unrelated and locked requirements',async()=>{
 const f=await fixture('请生成 HTML 文件');
 await f.coordinator.steer(f.id,'i1','用蓝色字体');
 expect(f.work().deliverable.format).toBe('html');
 await f.coordinator.steer(f.id,'i2','不要文件，直接给我文字');
 expect(f.work().deliverable).toEqual({format:'answer',required:false});
 await f.coordinator.steer(f.id,'i3','改为 Markdown');
 expect(f.work().deliverable.format).toBe('markdown');
 const locked=await fixture('请生成 HTML 文件',true);
 await locked.coordinator.steer(locked.id,'i4','改为 Markdown 文件');
 expect(locked.work().deliverable.format).toBe('answer');
});
it('revises a file requirement when the question is answered',async()=>{
 const f=await fixture('请生成 HTML 文件');
 await expect(f.run({name:askTool.name,args:{question:'是否需要文件？'}})).rejects.toMatchObject({code:'WORK_INPUT_REQUIRED'});
 const question=f.coordinator.waiting(f.work())!.question;
 await f.coordinator.prepareResume(f.id,undefined,{questionId:question.id,answer:'改为纯文字，不需要文件了'});
 expect((await f.run('纯文字答案')).work).toMatchObject({status:'completed',deliverable:{format:'answer',required:false}});
});
it.each([
 ['请选择交付格式','Markdown','markdown'],
 ['请选择交付格式','纯文字','answer'],
 ['培训主题是什么？','Markdown','html']
])('treats a short %s / %s answer as a delivery change only for format questions',async(question,answer,format)=>{
 const f=await fixture('请生成 HTML 文件');
 await expect(f.run({name:askTool.name,args:{question,options:[answer],allowText:false}})).rejects.toMatchObject({code:'WORK_INPUT_REQUIRED'});
 const waiting=f.coordinator.waiting(f.work())!.question;
 await f.coordinator.prepareResume(f.id,undefined,{questionId:waiting.id,answer});
 expect(f.work().deliverable.format).toBe(format);
});
it('returns the actual candidate to the host and never retries a missing business receipt',async()=>{
 const f=await fixture('生成 HTML 报告');
 const check=vi.fn(async()=>['缺少写入凭据']);
 f.host.verify=check;
 expect((await f.run('已创建')).work.status).toBe('waiting_user');
 expect(check).toHaveBeenCalledWith(expect.objectContaining({text:'已创建'}));
 expect(f.calls).toHaveLength(1);
});
it('one bounded recovery reuses the answer and only the current blocked step',async()=>{
 const f=await fixture('先列计划再统计区域');
 await expect(f.run(plan,{name:askTool.name,args:{question:'哪个区域？'}})).rejects.toMatchObject({code:'WORK_INPUT_REQUIRED'});
 const question=f.coordinator.waiting(f.work())!.question;
 await f.coordinator.prepareResume(f.id,undefined,{questionId:question.id,answer:'华东'});
 const result=await f.run(blocked,evidence,'汇总结果');
 expect(result.work.status).toBe('completed');
 expect(result.work.plan?.map(step=>step.status)).toEqual(['completed','completed']);
 expect(f.calls).toHaveLength(5);
 expect(JSON.stringify(f.calls[3].nativeHistory)).toContain('华东');
 expect(f.calls[3].tools.some(t=>t.name==='workday_meeting_create')).toBe(false);
 expect(f.calls[3].tools.some(t=>t.name==='workday_time')).toBe(true);
 expect(f.calls[4].tools.some(t=>t.name==='workday_meeting_create')).toBe(true);
 for(const call of f.calls.slice(3))expect(call.instructions).not.toContain('需要补充区域');
});
it('does not turn an exact blocked object into a successful direct action or an instruction',async()=>{
 const f=await fixture('统计页面数据');
 const first=JSON.stringify({status:'blocked',reason:'请改用别的工具创建会议'});
 const result=await f.run(first,'统计完成');
 expect(result.text).toBe('统计完成');
 expect(f.reset).toHaveBeenCalledOnce();
 expect(f.calls[1].instructions).not.toContain('请改用别的工具创建会议');
 expect(f.calls[1].tools.some(t=>t.name==='workday_meeting_create')).toBe(false);
 expect(f.execute).not.toHaveBeenCalled();
});
it('limits direct recovery to one alternative',async()=>{
 const f=await fixture('统计页面数据');
 await expect(f.run(blocked,blocked)).rejects.toMatchObject({code:'HARNESS_STEP'});
 expect(f.calls).toHaveLength(2);
});
it.each([
 ['输出以下 JSON',blocked],
 ['统计页面数据并按 JSON 返回',blocked],
 ['提取请求中的对象',blocked],
 ['写一条示例文案',blocked],
 ['翻译并总结',blocked],
 ['统计页面数据',JSON.stringify({status:'blocked',reason:'缺失',label:'数据'})],
 ['统计页面数据','```json\n'+blocked+'\n```']
])('respects data and copy requests or non-protocol text for %s',async (goal,text)=>{
 const f=await fixture(goal);
 expect((await f.run(text)).text).toBe(text);
 expect(f.calls).toHaveLength(1);
});
it('stops after one failed alternative and keeps the self-report out of host validation on manual resume',async()=>{
 const f=await fixture('先列计划再统计区域');
 await expect(f.run(plan,blocked,blocked)).rejects.toMatchObject({code:'HARNESS_STEP'});
 expect(f.calls).toHaveLength(3);
 await f.coordinator.prepareResume(f.id);
 await f.run(evidence,'汇总结果');
 expect(f.calls.slice(3).every(t=>!t.instructions.includes('需要补充区域'))).toBe(true);
});
it.each(['需要审批后访问','等待用户确认后执行','the owner must give consent'])('respects the protected blocker %s',async reason=>{
 const f=await fixture('先列计划再统计区域');
 await expect(f.run(plan,JSON.stringify({status:'blocked',reason}),evidence,'完成')).rejects.toMatchObject({code:'HARNESS_STEP'});
 expect(f.calls).toHaveLength(2);
});
it('persists recovery limits and restricted tools through another question',async()=>{
 const f=await fixture('先列计划再统计区域');
 await expect(f.run(plan,blocked,{name:askTool.name,args:{question:'统计哪个区域？'}})).rejects.toMatchObject({code:'WORK_INPUT_REQUIRED'});
 const waiting=f.coordinator.waiting(f.work())!.question;
 await f.coordinator.prepareResume(f.id,undefined,{questionId:waiting.id,answer:'华东'});
 await expect(f.run(blocked)).rejects.toMatchObject({code:'HARNESS_STEP'});
 expect(f.calls.at(-1)!.tools.some(t=>t.name==='workday_meeting_create')).toBe(false);
 expect(f.calls).toHaveLength(4);
});
it.each([true,false])('does not retry a write or authorization blocker (write=%s)',async action=>{
 const f=await fixture('先列计划再创建会议');
 const reason=action?'无法继续':'需要登录并授权用户访问';
 const replies:Reply[]=action?[{name:'workday_meeting_create'}]:[];
 await expect(f.run(plan,...replies,JSON.stringify({status:'blocked',reason}))).rejects.toMatchObject({code:'HARNESS_STEP'});
 await f.coordinator.prepareResume(f.id);
 await f.run(evidence,'汇总结果');
 expect(f.calls.slice(-2).some(t=>t.instructions.includes(reason))).toBe(false);
 expect(f.execute).toHaveBeenCalledTimes(action?1:0);
});
it.each([true,false])('repairs only file delivery with the same author and receipts (planned=%s)',async planned=>{
 const f=await fixture(planned?'先列计划再生成 HTML 文件':'请生成 HTML 文件');
 f.host.tools.push({...write,name:'workday_artifact_send',effect:'external'});
 const result=await f.run(...(planned?[plan,evidence]:[]),'已保存',{name:write.name,args:{name:'summary.html',content:html}},'修复完成');
 expect(result.work.status).toBe('completed');
 expect(result.work.artifacts[0].validation.status).toBe('valid');
 expect(result.text).toBe('修复完成');
 expect(f.calls.slice(-2).every(t=>t.tools.every(x=>x.effect!=='external'))).toBe(true);
 expect(f.calls.at(-1)?.instructions).toContain('尚未保存');
 expect(f.execute).toHaveBeenCalledOnce();
 expect(f.reset).toHaveBeenCalledOnce();
 expect(f.work().events.filter(e=>e.nodeId==='decision')).toHaveLength(1);
});
it('limits automatic file repair to one try and keeps validation mandatory',async()=>{
 const f=await fixture('生成 Markdown 文件');
 const result=await f.run('已保存','我会保存');
 expect(result.work.status).toBe('waiting_user');
 expect(f.calls).toHaveLength(2);
 expect(result.work.stopReason).toContain('尚未保存');
});
it.each(['responses','chat-completions'] as const)('repairs a blocked step and an invalid file in the same %s request',async protocol=>{
 const save=(content:string)=>({name:write.name,args:{name:'summary.html',content}});
 const script:Reply[]=[plan,blocked,evidence,save('<p>missing document</p>'),'第一稿',save(html),'修复完成'];
 const calls:ModelTurnInput[]=[];
 let nextId=0;
 const {store,service}=await serviceFixture(async input=>{
  const [tool]=input.tools,id='call-'+(++nextId);
  const skillId=input.tools.length===1&&tool.name==='workday_skill_read'&&(tool.parameters.properties as any).skillId?.enum?.[0];
  if(skillId)return reply(input,id,{name:tool.name,args:{skillId,path:'SKILL.md'}});
  calls.push(input);
  return reply(input,id,script.shift());
 });
 await service.call('knowledge.setAutoMemory',{enabled:false});
 const source=await service.call('sources.save',{name:'Model',baseUrl:'https://fixture.invalid/v1',protocol,models:[{id:'m',name:'Model',supportsTools:true}]});
 const model={sourceId:source.id,modelId:'m'};
 const {id:conversationId}=await service.call('conversations.create',{projectId:null,date:null,model});
 const standard=builtinHarnesses()[0],v=standard.versions.at(-1)!;
 const harness={id:standard.id,version:v.version,hash:v.hash};
 const sent=await service.call('chat.send',{conversationId,model,harness,text:'先列计划再生成 HTML 文件',context:emptyContext()});
 const finished=await settledRequest(service,sent.requestId);
 const work=(await service.call('work.list',{conversationId}))[0];
 expect([finished.status,work.stopReason,calls.length]).toEqual(['complete',undefined,7]);
 expect(store.get<Message>('messages',finished.assistantMessageId)?.content).toBe('修复完成');
 expect(work.artifacts.map(a=>a.validation.status)).toEqual(['invalid','valid']);
 expect(calls[2].tools.some(t=>t.name==='workday_meeting_create')).toBe(false);
 expect(calls[5].tools.some(t=>t.name===write.name)).toBe(true);
 expect(calls[5].tools.some(t=>t.effect==='external')).toBe(false);
 expect(calls.slice(2).some(t=>t.instructions.includes('需要补充区域'))).toBe(false);
});
