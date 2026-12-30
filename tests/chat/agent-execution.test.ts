import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {expect,it,vi} from 'vitest';
import {emptyContext,type Message} from '../../src/shared/types';
import {builtinHarnesses} from '../../src/main/cowork/harness-validator';
import {runModelTurn} from '../../src/main/chat/model-adapter';
import {fixture} from '../fixtures/chat-service';
import {settledRequest} from '../fixtures/request-completion';

const standard=builtinHarnesses()[0],version=standard.versions.at(-1)!;
const harness={id:standard.id,version:version.version,hash:version.hash};
const ask={name:'workday_ask_user',args:{question:'按哪个区域统计？'}};
const plan='{"steps":["汇总交付"]}';
const create={name:'workday_meeting_create',args:{title:'方案评审',start:'2030-05-04T15:00:00+08:00',end:'2030-05-04T15:30:00+08:00'}};
const goal='请添加一场 2030 年 5 月 4 日下午三点的方案评审会议';
const url='https://alidocs.dingtalk.com/i/nodes/fixture_1';
const defaults={version:2 as const,compactCatalog:true,discovery:false,feedback:false,memory:false};
type Reply=string|{name:string;args:object};

async function scenario(protocol:'responses'|'chat-completions',script:Reply[]){
 const f=await fixture(runModelTurn);
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const src=await f.service.call('sources.save',{name:'Fixture',baseUrl:'https://fixture.invalid/v1',protocol,models:[{id:'m',name:'Model',supportsTools:true}]});
 const model={modelId:'m',sourceId:src.id};
 const project=await f.service.call('projects.save',{name:'Fixture',description:'',directory:f.dir});
 const chat=await f.service.call('conversations.create',{projectId:project.id,model,date:null});
 const log:{tools:string[];text:string;instructions:string}[]=[];
 vi.stubGlobal('fetch',async(input:string,init:RequestInit)=>{
  if(!input.startsWith('https://fixture.invalid/'))throw Error('Unexpected network');
  const b=JSON.parse(String(init.body)),tools=(b.tools??[]).map((t:any)=>t.function??t);
  const entry=tools.length===1&&tools[0].name==='workday_skill_read'&&tools[0].parameters.properties.skillId?.enum?.[0];
  const action=entry?{name:'workday_skill_read',args:{skillId:entry,path:'SKILL.md'}}:script.shift();
  if(!action)throw Error('Unexpected turn');
  if(!entry)log.push({tools:tools.map((t:any)=>t.name),text:JSON.stringify(b),instructions:b.instructions??b.messages[0].content});
  const id=randomUUID();
  const call=typeof action==='string'?null:{name:action.name,arguments:JSON.stringify(action.args)};
  return Response.json(protocol==='responses'?{id,status:'completed',output:[call?
   {type:'function_call',call_id:id,...call}:{type:'message',role:'assistant',content:[{type:'output_text',text:action}]}]}:
   {id,choices:[{finish_reason:call?'tool_calls':'stop',message:call?
    {role:'assistant',content:null,tool_calls:[{id,type:'function',function:call}]}:{role:'assistant',content:action}}]});
 });
 // A question suspends generation without emitting a terminal chat event.
 const send=async(text:string,context=emptyContext())=>{
  const receipt=await f.service.call('chat.send',{conversationId:chat.id,model,harness,text,context});
  await f.service['generationDone'].get(receipt.requestId);
  return receipt;
 };
 const begin=async(text:string,context=emptyContext())=>settledRequest(f.service,(await send(text,context)).requestId);
 const answer=async(text:string)=>{
  expect(f.store.get<any>('conversations',chat.id)?.waitingRequestId).toBeTruthy();
  const w=(await f.service.call('work.list',{conversationId:chat.id})).at(-1)!;
  await f.service.call('work.answer',{id:w.id,questionId:w.question!.id,answer:text});
  await f.service['generationDone'].get(w.requestId);
  return settledRequest(f.service,w.requestId);
 };
 const work=async()=>(await f.service.call('work.list',{conversationId:chat.id})).at(-1)!;
 return {...f,chat,model,log,send,begin,answer,work};
}

const aligned=(summary:string)=>JSON.stringify({summary,constraints:['共享屏幕不被打断'],criteria:['结束恢复月历'],steps:[summary]});
it('goal alignment waits across recovery, rejects stale answers and executes only the corrected plan',async()=>{
 const t=await scenario('responses',[aligned('悬停查看全文'),aligned('点击查看全文'),'已改为点击查看。']);
 await t.send('/对齐 处理一下菜单栏文字稿');
 const first=await t.work();
 expect(first).toMatchObject({status:'waiting_user',alignment:{summary:'悬停查看全文'},question:{kind:'goal_confirm'}});
 expect(t.log.map(r=>r.tools)).toEqual([[]]);
 await t.service.recover();
 await expect(t.service.call('work.resume',{id:first.id})).rejects.toThrow();
 await expect(t.service.call('work.steer',{id:first.id,inputId:randomUUID(),text:'继续',interrupt:true})).rejects.toThrow();
 await t.service.call('work.answer',{id:first.id,questionId:first.question!.id,answer:'纠正：点击才显示'});
 await t.service['generationDone'].get(first.requestId);
 const next=await t.work();
 expect(next).toMatchObject({status:'waiting_user',alignment:{summary:'点击查看全文',revision:first.revision+1}});
 expect(next.question?.id).not.toBe(first.question?.id);
 await expect(t.service.call('work.answer',{id:first.id,questionId:first.question!.id,answer:'按这个做'})).rejects.toThrow();
 expect(t.log.map(r=>r.tools)).toEqual([[],[]]);
 expect(t.log[1].text).toContain('点击才显示');
 expect((await t.answer('按这个做')).status).toBe('complete');
 expect(t.log).toHaveLength(3);
 expect(t.log[2].text).toContain('结束恢复月历');
 expect((await t.work()).plan).toEqual([{id:'step-1',status:'completed',title:'点击查看全文'}]);
});

it('goal alignment clarifies one material choice and continues without another confirmation',async()=>{
 const q={summary:'整理会议记录',question:{prompt:'要整理哪一项？',options:['这场纪要','以后的规则']}};
 const t=await scenario('chat-completions',[JSON.stringify(q),aligned('整理这场纪要'),'已整理。']);
 await t.send('整理一下会议记录');
 expect(await t.work()).toMatchObject({status:'waiting_user',question:{kind:'goal_clarify',options:q.question.options}});
 expect((await t.answer('这场纪要')).status).toBe('complete');
 expect(t.log).toHaveLength(3);
 expect(t.log[1].text).toContain('这场纪要');
 expect((await t.work()).alignment?.summary).toBe('整理这场纪要');
});

it('goal alignment reflection is a complete answer without author, tools or file delivery',async()=>{
 const t=await scenario('responses',[JSON.stringify({summary:'希望导出会议记录',constraints:['仅限本周'],criteria:['内容完整']})]);
 const result=await t.begin('只说说你怎么理解，先别动手。我想导出一个 HTML 文件');
 expect(result.status).toBe('complete');
 expect(t.log.map(r=>r.tools)).toEqual([[]]);
 expect(await t.work()).toMatchObject({status:'completed',deliverable:{required:false},artifacts:[]});
 expect(t.store.get<Message>('messages',(await t.work()).assistantMessageId)?.content).toContain('希望导出会议记录');
});

it('goal alignment can switch to confirmation in a clarification and stop there',async()=>{
 const q={summary:'整理会议记录',question:{prompt:'哪场会议？',options:[]}};
 const t=await scenario('responses',[JSON.stringify(q),aligned('整理周会纪要'),'未确认不应执行']);
 await t.send('整理一下会议记录');
 const first=await t.work();
 await t.service.call('work.answer',{id:first.id,questionId:first.question!.id,answer:'周会，等我确认再执行'});
 await t.service['generationDone'].get(first.requestId);
 const next=await t.work();
 expect(next.question?.kind).toBe('goal_confirm');
 expect(t.log.map(r=>r.tools)).toEqual([[],[]]);
 const backup=await t.service.backup();
 expect(backup.rows.workSessions.find(w=>w.id===next.id)).toMatchObject({status:'stopped',alignment:{summary:'整理周会纪要'}});
 expect(JSON.stringify(backup)).not.toContain(next.question!.id);
 const file=path.join(t.dir,'goal-backup.json');
 await writeFile(file,JSON.stringify(backup));t.backup(file);
 expect((await t.service.call('data.validate',{}))?.token).toBeTruthy();
 await t.service.call('work.stop',{id:next.id});
 await expect(t.service.call('work.answer',{id:next.id,questionId:next.question!.id,answer:'按这个做'})).rejects.toThrow();
});

it('goal alignment holds an image request and accepts at most one concurrent confirmation',async()=>{
 const t=await scenario('responses',[aligned('生成海报'),'交付']);
 await t.send('/对齐 生成一张海报');
 const w=await t.work();
 expect(w.question?.kind).toBe('goal_confirm');
 expect(t.log.map(r=>r.tools)).toEqual([[]]);
 const yes=()=>t.service.call('work.answer',{id:w.id,questionId:w.question!.id,answer:'按这个做'});
 const answers=await Promise.allSettled([yes(),yes()]);
 await t.service['generationDone'].get(w.requestId);
 expect(answers.filter(a=>a.status==='fulfilled')).toHaveLength(1);
 expect(t.log).toHaveLength(2);
});

it('goal alignment honors the one-shot command when standard is shown by default',async()=>{
 const t=await scenario('responses',[aligned('整理需求'),'完成','你好']);
 const sent=await t.service.call('chat.send',{conversationId:t.chat.id,model:t.model,harness:null,text:'/对齐 整理需求',context:emptyContext()});
 await t.service['generationDone'].get(sent.requestId);
 expect((await t.work()).question?.kind).toBe('goal_confirm');
 await t.answer('按这个做');
 expect(t.log[1].text).toContain('用户已确认本次目标');
 expect(t.store.get<any>('conversations',t.chat.id)?.harness).toBeUndefined();
 const again=await t.service.call('chat.send',{conversationId:t.chat.id,model:t.model,text:'你好',context:emptyContext()});
 await t.service['generationDone'].get(again.requestId);
 expect((await t.work()).harness.ref.id).not.toBe(harness.id);
 expect(t.log).toHaveLength(3);
});

it('goal alignment verifies a corrected meeting request against receipts',async()=>{
 const t=await scenario('responses',[aligned('整理材料'),aligned('安排周会'),'已添加。']);
 await t.send('/对齐 整理一下');
 const first=await t.work();
 await t.service.call('work.answer',{id:first.id,questionId:first.question!.id,answer:'纠正：'+goal});
 await t.service['generationDone'].get(first.requestId);
 expect((await t.answer('按这个做')).status).toBe('failed');
 expect((await t.work()).stopReason).toContain('会议');
});

it('goal alignment honors a new hold in a typed tool answer before resuming the author',async()=>{
 const t=await scenario('responses',[ask,aligned('按华东统计'),'已汇总。']);
 await t.send('按区域统计');
 const first=await t.work();
 expect(first.question?.kind).toBe('question');
 await t.service.call('work.answer',{id:first.id,questionId:first.question!.id,answer:'华东，先等我确认'});
 await t.service['generationDone'].get(first.requestId);
 expect((await t.work()).question?.kind).toBe('goal_confirm');
 expect(t.log[1].tools).toEqual([]);
 expect(t.log[1].text).toContain('华东');
 expect((await t.answer('按这个做')).status).toBe('complete');
 expect(t.log).toHaveLength(3);
});

it('goal alignment does not turn queued messages into confirmation',async()=>{
 const t=await scenario('responses',[aligned('核对文字'),'不应执行']);
 await t.send('/对齐 核对文字');
 const w=await t.work(),inputId=randomUUID();
 await t.service.call('chat.enqueue',{workId:w.id,inputId,text:'按这个做'});
 await expect(t.service.call('chat.steerQueued',{conversationId:t.chat.id,workId:w.id,inputId})).rejects.toThrow();
 await expect(t.service.call('chat.send',{conversationId:t.chat.id,model:t.model,text:'继续',context:emptyContext()})).rejects.toThrow();
 expect((await t.work()).question?.id).toBe(w.question?.id);
 expect(t.log).toHaveLength(1);
});

it('goal alignment never executes an invalid explicit confirmation plan',async()=>{
 const t=await scenario('responses',[plan,aligned('安排周会'),create,'已创建。']);
 await t.send('/对齐 '+goal);
 expect(t.log.map(r=>r.tools)).toEqual([[]]);
 const failed=await t.work();
 expect(failed).toMatchObject({status:'waiting_user',question:{options:['重新梳理']}});
 await t.service.call('work.answer',{id:failed.id,questionId:failed.question!.id,answer:'重新梳理'});
 await t.service['generationDone'].get(failed.requestId);
 expect((await t.work()).question?.kind).toBe('goal_confirm');
 expect(t.log.map(r=>r.tools)).toEqual([[],[]]);
 expect(t.store.list('localMeetings')).toHaveLength(0);
});

it('goal alignment uses the existing planning turn or skips it for simple requests',async()=>{
 const t=await scenario('responses',['录制',aligned('按要求更新并测试'),'已更新。']);
 await t.begin('把「开始录制」改成「录制」');
 expect(t.log).toHaveLength(1);
 expect((await t.work()).alignment).toBeUndefined();
 expect((await t.begin('先检查现有实现，然后修改菜单栏，最后测试并总结结果')).status).toBe('complete');
 expect(t.log).toHaveLength(3);
 expect((await t.work()).alignment?.summary).toBe('按要求更新并测试');
});

it.each([
 ['请保存会议纪要','已保存会议纪要。'],
 ['帮我写一个添加会议的按钮','已创建按钮。'],
 ['帮我给会议记录添加标题','已添加标题。'],
 ['建个会','尚未创建成功，缺少地点。'],
 ['帮我创建会议','如果创建成功，你会看到新的日程。'],
 ['翻译一下：已创建会议','I have created the meeting.']
])('does not treat other work or conditional text as a saved meeting: %s',async(input,answer)=>{
 const t=await scenario('responses',[answer]);
 expect((await t.begin(input)).status).toBe('complete');
});
it('checks a real reminder about meetings without demanding a meeting receipt',async()=>{
 const args={name:'会议提醒',prompt:'查看会议',spec:{kind:'daily',time:'08:00',timezone:'Asia/Shanghai'}};
 const t=await scenario('responses',[{name:'workday_schedule_create',args},'已创建定时任务，每天查看会议。']);
 const r=await t.begin('每天早上八点提醒我查看会议');
 expect(t.store.list('schedules')).toHaveLength(1);
 expect(r.status,r.error).toBe('complete');
});
it('does not run a scheduled write overtaken by a correction during validation',async()=>{
 const args={name:'日报',prompt:'汇总事项',spec:{kind:'daily',time:'08:00',timezone:'Asia/Shanghai'}};
 const t=await scenario('responses',[{name:'workday_schedule_create',args},'只展示日报草稿。']);
 const save=t.service['saveSchedule'].bind(t.service);
 t.service['saveSchedule']=async(input,chat)=>{
  if(chat)await t.service.call('work.steer',{id:chat.request.workId!,inputId:randomUUID(),text:'先不要定时，给我看草稿',interrupt:true});
  return save(input,chat);
 };
 expect((await t.begin('添加每天早上八点执行的日报定时任务')).status).toBe('complete');
 expect(t.store.list('schedules')).toHaveLength(0);
 expect(t.log.at(-1)?.text).toContain('先不要定时');
});
it('drops private choices on a model source change',async()=>{
 const t=await scenario('responses',[ask,'完成',plan,'后续']);
 await t.send('整理');
 await t.answer('REGION_OLD_ONLY');
 const src=await t.service.call('sources.save',{name:'Other',baseUrl:'https://fixture.invalid/v1',protocol:'responses',models:[{id:'m',name:'Model',supportsTools:true}]});
 const before=t.log.length;
 const next=await t.service.call('chat.send',{conversationId:t.chat.id,model:{modelId:'m',sourceId:src.id},harness,text:'先列计划再整理',context:emptyContext()});
 expect((await settledRequest(t.service,next.requestId)).status).toBe('complete');
 expect(t.log.slice(before).some(r=>r.text.includes('REGION_OLD_ONLY'))).toBe(false);
});
it.each(['已添加。','已创建成功。','已安排好了！'])('checks a bare success claim for a definite meeting request: %s',async answer=>{
 const t=await scenario('responses',[answer]);
 const r=await t.begin(goal);
 expect(r.status).toBe('failed');
 expect(r.error).toContain('会议');
});
it('keeps ordinary answers with a compact policy and equivalent empty optional selections',async()=>{
 const t=await scenario('responses',[ask,'完成',plan,'后续']);
 await t.service.call('settings.setExecutionDefaults',{policy:defaults});
 await t.send('整理');
 expect((await t.answer('REGION_B2')).status).toBe('complete');
 const before=t.log.length;
 await t.begin('先列计划再导出摘要',{...emptyContext(),attachmentRefs:[],conversationRefs:[],calendarTasks:false});
 expect(t.log.slice(before).map(m=>m.text.includes('REGION_B2'))).toEqual([true,true]);
});
it('does not transfer answers to consent prompts',async()=>{
 const t=await scenario('responses',[{name:ask.name,args:{question:'请选择',options:['授权','OPTION_X3']}},'完成',plan,'后续']);
 await t.send('整理');
 expect((await t.answer('OPTION_X3')).status).toBe('complete');
 const before=t.log.length;
 await t.begin('先列计划再导出摘要');
 expect(t.log.slice(before).some(m=>m.text.includes('OPTION_X3'))).toBe(false);
});
it('does not promote a model-proposed option to a typed link after trimming',async()=>{
 const t=await scenario('responses',[{name:ask.name,args:{question:'哪个链接？',options:[' '+url+' ']}},'完成']);
 await t.send('整理材料');
 expect((await t.answer(url)).status).toBe('complete');
 expect(t.log.at(-1)?.tools).not.toContain('workday_dingtalk_read');
});
it.each(['先列计划再设计一句访谈提问','先列计划再翻译这句问话','先列计划再润色问卷'])('keeps an intentional question as a deliverable: %s',async input=>{
 const t=await scenario('responses',[plan,'请告诉我统计哪个区域？']);
 expect((await t.begin(input)).status).toBe('complete');
 expect(t.log.length).toBe(2);
});
for(const protocol of ['responses','chat-completions'] as const){
 it(protocol+' asks for essential missing input instead of ending a plan on a bare clarification',async()=>{
  const t=await scenario(protocol,[plan,'请告诉我统计哪个区域？',ask,'已汇总华南数据']);
  const first=await t.send('先列计划再统计销售情况');
  expect(t.store.get<any>('requests',first.requestId)?.status).toBe('waiting_user');
  expect(t.log.at(-1)?.tools).not.toContain(create.name);
  const r=await t.answer('华南');
  expect(r.status).toBe('complete');
  expect(t.store.get<Message>('messages',r.assistantMessageId)?.content).toBe('已汇总华南数据');
 });
 it(protocol+' discards earlier tool evidence when narrowing a knowledge reference to an excerpt',async()=>{
  const script:Reply[]=[];
  const t=await scenario(protocol,script);
  const doc=await t.service.call('knowledge.save',{name:'Doc',content:'SHARE_ONLY_THIS\nOMIT_ALL_ELSE',projectId:t.chat.projectId});
  const ref={id:doc.id,version:doc.version};
  const read={name:'workday_knowledge',args:{operation:'read',id:doc.id}};
  script.push(read,'已读',read,'完成');
  await t.begin('阅读文件',{...emptyContext(),knowledgeRefs:[ref]});
  expect(t.log.at(-1)?.text).toContain('OMIT_ALL_ELSE');
  const count=t.log.length;
  expect((await t.begin('再看选中的段落',{...emptyContext(),knowledgeRefs:[{...ref,excerpt:'SHARE_ONLY_THIS'}]})).status).toBe('complete');
  expect(t.log.at(-1)?.text).toContain('SHARE_ONLY_THIS');
  expect(t.log.slice(count).some(r=>r.text.includes('OMIT_ALL_ELSE'))).toBe(false);
 });
 it(protocol+' rejects a claimed scheduled task without any host call',async()=>{
  const t=await scenario(protocol,['已为你创建定时任务。']);
  const r=await t.begin('帮我添加一个每天早上八点的定时任务');
  expect(r.status).toBe('failed');
  expect(r.error).toContain('定时任务');
 });
 it.each([true,false])(protocol+' drops private tool results on deselection, planned=%s',async planned=>{
  const script:Reply[]=[];
  const t=await scenario(protocol,script);
  const doc=await t.service.call('knowledge.save',{name:'Fixture',content:'ONLY_IN_TOOL',projectId:t.chat.projectId});
  const prefix=planned?'先列计划再':'';
  script.push(...(planned?[plan]:[]),{name:'workday_knowledge',args:{operation:'read',id:doc.id}},'已读',...(planned?[plan]:[]),'完成');
  expect((await t.begin(prefix+'阅读资料',{...emptyContext(),knowledgeRefs:[{id:doc.id,version:doc.version}]})).status).toBe('complete');
  expect(t.log.at(-1)?.text).toContain('ONLY_IN_TOOL');
  const count=t.log.length;
  expect((await t.begin(prefix+'整理摘要')).status).toBe('complete');
  expect(t.log.slice(count).some(x=>x.text.includes('ONLY_IN_TOOL'))).toBe(false);
 });
 it.each([true,false])(protocol+' keeps a scoped answer when switching to planned=%s',async planned=>{
  const t=await scenario(protocol,[plan,ask,'汇总完成',...(planned?[plan]:[]),'二次整理']);
  await t.send('先列计划再汇总');
  expect((await t.answer('REGION_A1')).status).toBe('complete');
  const next=t.log.length;
  expect((await t.begin(planned?'先列计划再提炼':'精简')).status).toBe('complete');
  expect(t.log.slice(next).every(round=>round.text.includes('REGION_A1'))).toBe(true);
 });
 it(protocol+' accepts user-supplied links and drops web tools on a later offline answer',async()=>{
  const t=await scenario(protocol,[{name:ask.name,args:{question:'文档链接？'}},ask,'已收到']);
  await t.send('联网查一下天气');
  await t.answer(url);
  expect(t.log.at(-1)?.tools).toContain('workday_dingtalk_read');
  expect((await t.answer('不要联网，只用本地信息')).status).toBe('complete');
  expect(t.log.at(-1)?.tools).not.toContain('workday_web_search');
  expect(t.log.at(-1)?.tools).not.toContain('workday_dingtalk_read');
 });
 it(protocol+' applies offline changes before the next proposal',async()=>{
  const t=await scenario(protocol,[ask,'已改用本地']);
  await t.send('联网查一下天气');
  expect((await t.answer('不要联网')).status).toBe('complete');
  expect(t.log[0].tools).toContain('workday_web_search');
  expect(t.log.at(-1)?.tools).not.toContain('workday_web_search');
 });
 it(protocol+' rejects a claimed meeting write without a matching receipt',async()=>{
  const t=await scenario(protocol,['已添加方案评审会议。']);
  const r=await t.begin(goal);
  expect(t.store.list('localMeetings')).toHaveLength(0);
  expect(r.status).toBe('failed');
  expect(r.error).toMatch(/会议.*(回执|核实)/);
  expect(t.store.get<Message>('messages',r.assistantMessageId)?.content).not.toContain('已添加');
 });
 it(protocol+' checks the host prompt and retains a real calendar receipt',async()=>{
  const t=await scenario(protocol,[create,'已添加方案评审会议。']);
  expect((await t.begin(goal)).status).toBe('complete');
  expect(t.store.list('localMeetings')).toHaveLength(1);
  const system=t.log.at(-1)!.instructions;
  expect(system.includes('reversible')&&system.includes('latest user')).toBe(true);
  expect(system).not.toContain('plan multi-step work');
 });
 it(protocol+' drops an unsent calendar change when new guidance arrives at dispatch',async()=>{
  const t=await scenario(protocol,[create,'仅提供时间。']);
  const save=t.service['saveLocalMeeting'].bind(t.service);
  let changed=false;
  t.service['saveLocalMeeting']=async(input,chat)=>{
   if(chat&&!changed){
    changed=true;
    await t.service.call('work.steer',{id:chat.request.workId!,inputId:randomUUID(),text:'不要建会了，只提供时间',interrupt:true});
   }
   return save(input,chat);
  };
  expect((await t.begin(goal)).status).toBe('complete');
  expect(changed).toBe(true);
  expect(t.store.list('localMeetings')).toHaveLength(0);
  expect(t.log.at(-1)?.text.includes('不要建会了')).toBe(true);
 });
 it(protocol+' resumes an interrupted write in place on an unqualified continue only',async()=>{
  const script:Reply[]=[create];
  const t=await scenario(protocol,script);
  if(protocol==='chat-completions')await t.service.call('settings.setExecutionDefaults',{policy:defaults});
  // The scripted connection fails after the real tool transaction.
  const first=await t.begin(goal);
  expect(first.status).toBe('failed');
  expect(t.store.list('localMeetings')).toHaveLength(1);
  script.push(create,'已创建会议。',create,'已创建会议。');
  const next=await t.begin('继续');
  expect(next.id).toBe(first.id);
  expect(next.status).toBe('complete');
  expect(t.store.list('localMeetings')).toHaveLength(1);
  expect((await t.begin('请再添加一场相同的会议')).status).toBe('complete');
  expect(t.store.list('localMeetings')).toHaveLength(2);
 });
 it.each([true,false])(protocol+' revalidates the page after a question, unchanged=%s',async same=>{
  const observe={name:'workday_browser',args:{action:'observe'}};
  const t=await scenario(protocol,[observe,ask,...(same?[observe]:[]),'完成']);
  let page='A',token:string|null=null;
  const execute=vi.fn(async()=>({result:{text:'data'}}));
  const browser={
    pageIdentity:()=>page,
    grant:(_c:string,_p:string|null,key?:string)=>token===key?token:null,
    bindTab:()=>({available:()=>true,acquire:async()=>token=randomUUID()}),
    execute,release:()=>{token=null;}
  };
  t.service.browserHost=browser;
  await t.send('统计当前页');
  expect(t.store.get<any>('conversations',t.chat.id)?.waitingRequestId).toBeTruthy();
  expect(token).toBeNull();
  if(!same)page='B';
  expect((await t.answer('华南')).status).toBe('complete');
  expect(t.log[2].tools.includes('workday_browser')).toBe(same);
  expect(t.log[2].instructions.includes('previous page is no longer available')).toBe(!same);
  expect(execute).toHaveBeenCalledTimes(same?2:1);
  expect(token).toBeNull();
 });
}
