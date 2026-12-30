import {expect,it} from 'vitest';
import {goalContext,goalInstructions,goalMode,holdsExecution,parseGoalPlan} from '../../src/main/cowork/goal-alignment';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
import {supportsAlignment} from '../../src/shared/goal-mode';

it('keeps the new route distinct from saved workflows and old standard snapshots',()=>{
 const id=BUILTIN_HARNESS_IDS.standard;
 expect(supportsAlignment({id,version:4})).toBe(true);
 for(const ref of [null,undefined,{id,version:3},{id:BUILTIN_HARNESS_IDS.adversarial,version:4}]){
  expect(supportsAlignment(ref)).toBe(false);
 }
});

it('holds special actions only for confirmation or reflection',()=>{
 expect(['/对齐 生成图片','只复述我的目标','优化一下工作流','帮我查资料'].map(holdsExecution)).toEqual([true,true,false,false]);
});

it.each([
 '/对齐 生成一张海报','  /对齐：补齐导出功能','请先确认目标，再开始开发',
 '先复述你对目标的理解，等我确认再执行','先说说理解，等我确认后再做',
 '我确认之前不要开始执行任何任务','在我确认你真正理解我的目标之前，不要开始执行任何任务。',
 '先让我确认一下你的理解。','等我点头再继续','Wait for my approval before you start.',
 '翻译这段话，等我确认再执行：“先别动手”','请等我说可以再动手。','必须先征得我的同意。',
 '确认后再执行','未经我确认，不要执行。','先复述我想要的结果，等我回复再继续','等我确认再做，可以吗？',
 '先把计划给我看，我同意了再做','确认目标后再执行','先向我确认需求','先和我确认再开始',
 '在没有得到我明确确认前，请不要动手。','Please restate the goal and wait for me to confirm.',
 'Do not proceed without my approval.'
])('waits for an explicit confirmation request in %s',text=>expect(goalMode(text)).toBe('confirm'));

it.each([
 '只说说你怎么理解，先别动手。我想导出一个 HTML 文件','先别执行，用自己的话复述我的目标。',
 '只想听听你对需求的理解','不要执行任何操作，请重新说说你的理解','方向错了，先停一下',
 'Just restate my goal in your own words. Do not act.','请复述我的目标。','先不要做任何操作',
 '先理解一下我的目标，不要直接执行','不用执行，帮我复述一下你理解的目标'
])('keeps an understanding-only request free of execution in %s',text=>expect(goalMode(text)).toBe('reflect'));

it.each([
 '整理一下会议记录','把会议记录整理一下。','请帮我优化一下工作流','帮我改进这个功能',
 '方向错了，录制时要显示全文','我不是这个意思，改成点击查看','纠正：点击才显示',
 '录制不弹窗，悬停看全文，结束恢复月历','帮我优化一下这个','请先复述我的目标，然后直接执行，无需我确认。'
])('requests a goal and plan together for %s',text=>expect(goalMode(text)).toBe('auto'));

it.each([
 '把「开始录制」改成「录制」','查来源并给出建议','请先检查代码，再改菜单栏并补测试','整理','优化','调整','帮我优化一下',
 '总结本周会议记录','整理一下会议记录，按时间列出要点','按名字整理一下名单',
 '不用等我确认，直接做','不要先确认目标','先确认目标目录是否存在','不要复述我的目标，直接做','请别再等我确认了',
 '帮我查一下来源和改进建议，不要修改代码。','不要执行脚本，读一下代码给我结论。','先别修改，给我一个方案。',
 '请先对现有需求做调研','先总结项目目标和进度，最后写报告','查一下来源并给出建议，先别实施。','无需等我明确确认',
 '需要先确认目标吗？','等我确认是什么意思？','请把这句话翻译成英文：等我确认再执行',
 '解释下面的 prompt\n先复述我的目标，等我确认后再做','请分析这个例子：/对齐 先说说你的理解，等我确认',
 '原样返回「先说说你怎么理解，等我确认」','请解释 “等我确认” 和 「先别动手」',
 '请改一下文字\n> 先复述理解，等我确认。','请检查代码\n```txt\n/对齐 等我确认\n```',
 '请检查代码\n```txt\n/对齐 等我确认','原样输出这句话：等我确认再执行','比如：先复述目标，等我确认再做',
 '按钮文案是 `先确认目标`','/对齐方式有哪些？','Do not wait for my approval, just proceed.',
 '不用等我回复，继续做','不必再跟我确认目标','No need to wait for me to confirm.','先确认目标目录，再执行测试'
])('does not override normal routing for %s',text=>expect(goalMode(text)).toBe('normal'));

const alignment={summary:'共享屏幕时避免干扰',constraints:['保留会议文字稿'],criteria:['点击后能看全文'],assumption:'沿用现有入口'};
const planned={...alignment,steps:[' 调整入口 ','验证并交付']};
const question={prompt:'什么时候显示？',options:['悬停','点击']};
it('normalizes a fenced plan and lets the host assign step identity and state',()=>{
 expect(parseGoalPlan('```json\n'+JSON.stringify(planned)+'\n```','confirm')).toEqual({alignment,plan:[
  {id:'step-1',status:'pending',title:'调整入口'},{id:'step-2',status:'pending',title:'验证并交付'}
 ]});
});
it('allows only an isolated question or reflection when no plan is ready',()=>{
 const summary='分清要处理的会议范围',alignment={summary,constraints:[],criteria:[]};
 expect(parseGoalPlan(JSON.stringify({summary,question}),'auto')).toEqual({alignment,question});
 expect(parseGoalPlan(JSON.stringify({summary}),'reflect')).toEqual({alignment});
});
it('limits legacy steps-only fallback to ordinary planning',()=>{
 const legacy='{"steps":["交付"]}';
 expect(parseGoalPlan(legacy,'normal')).toEqual({plan:[{id:'step-1',title:'交付',status:'pending'}]});
 for(const mode of ['auto','confirm','reflect'] as const)expect(()=>parseGoalPlan(legacy,mode)).toThrow(expect.objectContaining({code:'HARNESS_PLAN'}));
});
it.each([
 null,{...planned,summary:' '},{...planned,summary:'a'.repeat(501)},{...planned,constraints:['a\nb']},
 {...planned,criteria:[]},{...planned,criteria:['a',' a ']},{...planned,steps:['x','x']},
 {...planned,steps:[{title:'保存',status:'completed'}]},{...planned,revision:4},{...planned,question},
 {...alignment,question:{...question,options:['a',' a ']}},{...alignment,question:{prompt:'请输入密码',options:[]}},
 {...alignment,question:{...question,allowText:true}}
])('rejects invalid or conflicting goal output %# without fallback',data=>{
 for(const mode of ['normal','auto','confirm'] as const)expect(()=>parseGoalPlan(JSON.stringify(data),mode)).toThrow(expect.objectContaining({code:'HARNESS_PLAN'}));
});
it('does not accept proposed work or questions as a reflection',()=>{
 for(const data of [planned,{...alignment,question}])expect(()=>parseGoalPlan(JSON.stringify(data),'reflect')).toThrow(expect.objectContaining({code:'HARNESS_PLAN'}));
});
it('keeps the planner role and separates user intent from untrusted derived context',()=>{
 expect(goalInstructions('auto')).toContain('你是流程规划节点');
 expect(goalInstructions('auto')).toContain('"question"');
 expect(goalInstructions('reflect')).not.toContain('"steps"');
 const context=goalContext({...alignment,revision:2});
 for(const phrase of ['用户原话','纠正','不授予权限','验收','点击后能看全文'])expect(context).toContain(phrase);
});
