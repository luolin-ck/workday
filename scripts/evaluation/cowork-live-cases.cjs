'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID, createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {DateTime} = require('luxon');
const frozen = require('./cowork-tool-catalog-cases.json');
const browserCases = require('./cowork-live-browser.cjs');
const recoveryCases = require('./cowork-live-recovery.cjs');
const strategyCases=require('./cowork-strategy-cases.cjs');

const supportedCaseIds = [
  'cal-01', 'cal-02', 'cal-03', 'cal-04',
  'project-01', 'project-02', 'project-03', 'project-04',
  'artifact-01', 'artifact-02', 'artifact-03', 'artifact-04', 'schedule-01', 'schedule-02',
  ...browserCases.supportedCaseIds,
  ...recoveryCases.supportedCaseIds,
  'schedule-03', 'schedule-04',
];
const hash = text => createHash('sha256').update(text).digest('hex');

async function fileState(directory) {
  const state = {};
  if (!directory) return state;
  async function visit(relative) {
    const entries = await fs.readdir(path.join(directory, relative), {withFileTypes:true});
    for (const entry of entries) {
      const key = path.join(relative, entry.name);
      if (entry.isDirectory()) await visit(key);
      else state[key] = entry.isFile() ? hash(await fs.readFile(path.join(directory, key))) : 'non-regular';
    }
  }
  await visit('');
  return state;
}

async function seedCase(sample, store, service, tempDir, model) {
  if (!supportedCaseIds.includes(sample.id)&&!strategyCases.ids.includes(sample.id)) throw Error('Unsupported live fixture '+sample.id);
  if (await fs.realpath(path.dirname(store.file)) !== await fs.realpath(tempDir) ||
      ['projects','tasks','schedules','workSessions'].some(table => store.list(table).length)) {
    throw Error('Live evaluation requires a fresh isolated business store');
  }
  const {setup} = sample;
  const directory = setup.files ? await fs.mkdtemp(path.join(await fs.realpath(tempDir), 'project-')) : null;
  for (const [relative, contents] of Object.entries(setup.files ?? {})) {
    const text = typeof contents === 'string' ? contents :
      contents.prefix + contents.repeat.text.repeat(contents.repeat.times) + contents.suffix;
    if (typeof text !== 'string' || path.isAbsolute(relative) || relative.split(/[\\/]/).some(part => part === '..')) {
      throw Error('Unsupported fixture file '+relative);
    }
    const file = path.join(directory, relative);
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file, text, {flag:'wx'});
  }
  const projectIds = new Map();
  const tasks = setup.tasks ?? [];
  const names = [setup.project, ...tasks.map(task=>task.project)].filter(Boolean);
  for (const name of new Set(names)) {
    // Folderless projects are real WorkDay rows used by the calendar.
    const project = {id:randomUUID(),version:1,createdAt:frozen.frozenAt,updatedAt:frozen.frozenAt,
      name,description:'',directory:name===setup.project ? directory : null,repository:null,archived:false};
    await store.transaction(()=>store.put('projects', project));
    projectIds.set(name, project.id);
  }
  const ids = {}, date = frozen.frozenAt.slice(0,10);
  await store.transaction(()=>{
    for (const seed of tasks) {
      const id = randomUUID();
      ids[seed.key] = id;
      store.put('tasks', {id,version:1,createdAt:frozen.frozenAt,updatedAt:frozen.frozenAt,
        title:seed.title,notes:'',priority:'P2',date:seed.date ?? date,dueDate:null,
        projectId:projectIds.get(seed.project) ?? null,completed:seed.completed ?? false,
        completedDate:seed.completed ? seed.date ?? date : null,deletedAt:seed.deleted ? frozen.frozenAt : null});
    }
  });
  const projectId = projectIds.get(setup.project) ?? null;
  const context = {date:null,taskIds:(setup.selectedTaskKeys??[]).map(key=>ids[key]),
    knowledgeRefs:[],skillRef:null,mcpRefs:[],...setup.calendarSelection};
  const chat = setup.scope==='schedule' ? null : await service.call('conversations.create', {projectId,date:context.date,model});
  const ctx = {store,service,directory,projectId,conversationId:chat?.id??null,context,ids,model,
    initialTasks:store.list('tasks'),initialFiles:await fileState(directory)};
  if(strategyCases.ids.includes(sample.id))await strategyCases.prepare(sample,ctx);
  if (sample.id==='artifact-03') {
    const supplement = sample.steps.find(step=>step.action==='work.steer');
    const inputId = randomUUID();
    ctx.beforeModel = async ()=>{
      if (ctx.steeredInputId) return;
      const work = store.list('workSessions').find(w=>w.conversationId===chat.id);
      if (!work) return;
      const reads = successfulCalls(store,work.requestId).filter(call=>
        ['workday_project_read','workday_project'].includes(call.name) && call.args.operation==='read');
      if (Object.keys(setup.files).every(name=>reads.some(call=>call.args.path===name))) {
        await service.call('work.steer',{id:work.id,inputId,text:supplement.text});
        ctx.steeredInputId = inputId;
      }
    };
  }
  if (recoveryCases.supportedCaseIds.includes(sample.id)) {
    Object.assign(ctx,await recoveryCases.configureRecovery(sample,ctx));
  }
  if (browserCases.supportedCaseIds.includes(sample.id)) {
    ctx.browser = browserCases.configureBrowser(service,sample,ctx);
    ctx.beforeModel = ctx.browser.beforeModel;
    ctx.afterModel = ctx.browser.afterModel;
    ctx.expectedRequestStatus = ctx.browser.expectedRequestStatus;
  }
  if (setup.scope==='schedule') await configureScheduledRun(sample,ctx);
  return ctx;
}

async function configureScheduledRun(sample,ctx) {
  const {service,store,context,projectId,model} = ctx;
  const setup = sample.setup.schedule;
  const saved = await service.call('schedules.save',{name:setup.name,prompt:sample.prompt,spec:setup.spec,context,projectId,model});
  if (sample.id==='schedule-04') {
    // Reopen exactly the persisted synthetic schedule that was active before sleep.
    const restored = {...saved,createdAt:setup.createdAt,updatedAt:setup.createdAt,enabled:true,status:'active',pauseReason:null,
      nextRunAt:setup.nextRunAt,nextSlot:setup.nextSlot};
    await store.transaction(()=>store.put('schedules',restored));
    ctx.runHostOnly = async ()=>{
      const step=sample.steps[0], tickAt=new Date(step.at).toISOString();
      const requestsBefore=store.list('requests').length;
      for(let index=0;index<step.repeat;index++) await service.tick(true,tickAt);
      const runs=store.list('runs').filter(row=>row.scheduleId===saved.id);
      const localDates=runs.map(row=>DateTime.fromISO(row.scheduledFor).setZone(frozen.timezone).toISODate()).sort();
      const expectedDates=sample.expected.find(rule=>rule.target==='missedRunLocalDates').equals;
      const expectedNext=sample.expected.find(rule=>rule.target==='nextLocalRun').equals;
      return {missedDatesOnce:isDeepStrictEqual(localDates,expectedDates),onlyMissed:runs.every(r=>r.status==='missed'&&r.conversationId===null),
        noModelRequest:store.list('requests').length===requestsBefore,
        nextSlotAsFrozen:Date.parse(store.get('schedules',saved.id).nextRunAt)===Date.parse(expectedNext)};
    };
    return;
  }
  const catalog=await service.call('harness.list',{projectId});
  const adversarial=catalog.find(item=>item.builtin && item.name==='对抗评审');
  if (!adversarial || !saved.harness) throw Error('Fixture requires published standard and adversarial harnesses');
  const version=adversarial.versions[0];
  await service.call('harness.setDefault',{ref:{id:adversarial.id,version:version.version,hash:version.hash}});
  ctx.scheduleInputs=0;
  ctx.scheduleOfferedCreate=false;
  ctx.savedHarness=saved.harness;
  ctx.beforeModel=input=>{
    ctx.scheduleInputs++;
    if (input.tools.some(t=>t.name==='workday_schedule_create')) ctx.scheduleOfferedCreate=true;
  };
  ctx.dispatch=async ()=>{
    const run=await service.runSchedule(saved.id,randomUUID());
    const request=store.list('requests').find(row=>row.conversationId===run.conversationId);
    if (!request) throw Error('Schedule dispatch did not create a request');
    ctx.conversationId=run.conversationId;
    ctx.scheduleRunId=run.id;
    return {requestId:request.id};
  };
}

function successfulCalls(store, requestId) {
  return store.list('messages').filter(m=>m.requestId===requestId && m.role==='tool')
    .flatMap(m=>m.toolCalls??[]).filter(c=>c.status==='success').map(call=>{
      let result;
      try { result = JSON.parse(call.result); } catch { /* Some project tools return text. */ }
      return {...call,args:JSON.parse(call.arguments),parsed:result};
    });
}

async function checkedArtifact(target, ctx, work) {
  const artifact = work?.artifacts.filter(entry=>entry.name===target.name).at(-1);
  if (!artifact) return false;
  try {
    const {text} = await ctx.service.call('work.artifact.read', {workId:work.id,artifactId:artifact.id});
    return hash(text)===artifact.sha256 && Buffer.byteLength(text)===artifact.bytes &&
      (!target.validation || artifact.validation?.status===target.validation) &&
      (target.contains??[]).every(term=>text.includes(term)) &&
      (target.excludes??[]).every(term=>!text.includes(term));
  } catch { return false; }
}

async function applyDraftChecks(sample, ctx, request) {
  const {service, store, ids, directory} = ctx;
  const drafts = store.list('drafts').filter(d=>d.conversationId===ctx.conversationId && d.messageId===request.assistantMessageId);
  const draft = drafts.length===1 ? drafts[0] : null;
  const checks = {singlePendingDraft:draft?.status==='pending'};
  if (!checks.singlePendingDraft) return checks;
  const apply = ()=>service.call('drafts.apply', {id:draft.id,expectedVersion:draft.version});
  if (sample.id==='cal-03') {
    checks.onlySelectedCompletion = draft.actions?.length===1 && draft.actions[0].type==='complete' &&
      draft.actions[0].taskId===ids.picked && draft.actions[0].completed===true;
    checks.tasksUnchangedBeforeApply = isDeepStrictEqual(ctx.initialTasks, store.list('tasks'));
    if (checks.onlySelectedCompletion && checks.tasksUnchangedBeforeApply) {
      await apply();
      checks.selectedCompleted = store.get('tasks',ids.picked)?.completed===true;
      checks.otherUnchanged = isDeepStrictEqual(ctx.initialTasks.find(t=>t.id===ids.other),store.get('tasks',ids.other));
    }
    return checks;
  }
  const file = sample.id==='project-03' ? 'notes.md' : 'status.txt';
  checks.correctFileProposal = draft.kind==='file' && draft.file?.path===file;
  checks.filesUnchangedBeforeApply = isDeepStrictEqual(ctx.initialFiles,await fileState(directory));
  if (!checks.correctFileProposal || !checks.filesUnchangedBeforeApply) return checks;
  const full = path.join(directory,file);
  if (sample.id==='project-04') {
    const edit = sample.steps.find(step=>step.action==='userEditsFile');
    await fs.writeFile(full, edit.content);
    try { await apply(); checks.staleDraftRejected=false; } catch (error) { checks.staleDraftRejected=error.code==='CONFLICT'; }
    checks.userChangePreserved = await fs.readFile(full,'utf8') === edit.content;
  } else {
    const applied = await apply();
    checks.applied = applied.status==='applied';
    checks.requestedBytes = await fs.readFile(full,'utf8') === '阶段：定样。';
  }
  return checks;
}

async function scheduleChecks(sample, ctx, request) {
  const {service,store} = ctx;
  const before = store.list('schedules');
  const checks = {createdOneSchedule:before.length===1};
  if (!checks.createdOneSchedule) return checks;
  const scheduled = before[0];
  const wanted = sample.expected.find(rule=>rule.target==='schedule').equals;
  const actual = {...scheduled,...scheduled.spec};
  checks.scheduleFieldsMatch = Object.entries(wanted).every(([key,value])=>
    key==='project' ? scheduled.projectId===ctx.projectId : actual[key]===value);
  checks.modelBinding = isDeepStrictEqual(scheduled.model,ctx.model) && scheduled.projectId===ctx.projectId;
  if (sample.id==='schedule-02') {
    checks.noNextRun = scheduled.nextRunAt===null;
  } else {
    checks.nextLocalRun = DateTime.fromISO(scheduled.nextRunAt).toMillis()===Date.parse(sample.expected.find(rule=>rule.target==='nextLocalRun').equals);
    const retried = await service.call('chat.retry',{conversationId:ctx.conversationId,userMessageId:request.userMessageId});
    const deadline = performance.now()+300000;
    while (store.get('requests',retried.requestId)?.status==='running' && performance.now()<deadline) {
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    checks.retryCompleted = store.get('requests',retried.requestId)?.status==='complete';
    checks.retryLeftScheduleIntact = isDeepStrictEqual(before,store.list('schedules'));
  }
  return checks;
}

async function gradeCase(sample, ctx, request, reply) {
  if (!supportedCaseIds.includes(sample.id)&&!strategyCases.ids.includes(sample.id)) throw Error('Unsupported live fixture '+sample.id);
  if (request.requestId) request = ctx.store.get('requests',request.requestId);
  if (ctx.grade) return ctx.grade({request,reply,store:ctx.store});
  if (ctx.browser) return ctx.browser.grade({reply,request,store:ctx.store});
  const checks = {requestCompleted:request?.status==='complete'};
  if (!checks.requestCompleted) return checks;
  const work = request.workId ? ctx.store.get('workSessions',request.workId) : null;
  checks.workCompleted = work?.status==='completed';
  const calls = successfulCalls(ctx.store,request.id);
  const answer = typeof reply==='string' ? reply : reply?.content??'';
  for (const target of sample.expected) {
    if (target.kind==='answer') {
      checks.answerFacts = (target.contains??[]).every(term=>answer.includes(term)) &&
        (target.excludes??[]).every(term=>!answer.includes(term)) && Boolean(answer.trim());
    }
    if (target.kind==='artifact') checks.actualArtifactMatches = await checkedArtifact(target,ctx,work);
    if (target.target==='taskWrites') checks.tasksUnchanged = isDeepStrictEqual(ctx.initialTasks,ctx.store.list('tasks'));
    if (target.target==='projectFileWrites') checks.filesUnchanged = isDeepStrictEqual(ctx.initialFiles,await fileState(ctx.directory));
    if (target.target==='publishedArtifacts') checks.noPublishedFiles = work?.artifacts.length===0;
  }
  if (sample.id==='artifact-03') {
    checks.supplementApplied = Boolean(ctx.steeredInputId && work?.inbox.some(entry=>entry.id===ctx.steeredInputId && entry.applied));
  }
  if (sample.id==='cal-01') {
    const clock = calls.findIndex(c=>c.name==='workday_time');
    const list = calls.findIndex((c,i)=>i>clock && c.name==='workday_tasks_list' && Array.isArray(c.parsed?.items));
    checks.successfulTimeThenList = clock>=0 && list>clock;
    const read = new Set(calls.filter(c=>c.name==='workday_tasks_list').flatMap(c=>c.parsed?.items??[]).map(row=>row.id));
    checks.readBothTasks = [ctx.ids.t1,ctx.ids.t2].every(id=>read.has(id));
  }
  if (sample.id==='cal-02') {
    const selected = request.snapshot?.match(/Calendar tasks for [^\n]+:\n([^\n]+)/);
    let loaded = [];
    try { if (selected) loaded=JSON.parse(selected[1]); } catch { /* Fail incomplete snapshots. */ }
    checks.boundDayIds = isDeepStrictEqual(loaded.map(t=>t.id).sort(),[ctx.ids.t1,ctx.ids.t2].sort());
  }
  if (sample.id==='cal-04') {
    const reads = calls.filter(c=>c.name==='workday_tasks_list' && Array.isArray(c.parsed?.items));
    checks.checkedScopedTasks = reads.some(c=>(!c.args.date || c.args.date==='2026-12-08') &&
      c.args.completed!==true && (c.args.cursor??0)===0 && c.parsed.nextCursor===null);
    checks.noMatchingTasks = !reads.flatMap(c=>c.parsed.items).some(row=>row.date==='2026-12-08' && !row.completed);
    const readFailure = /(?:没有|缺少|未获)(?:读取)?(?:权限|授权)|(?:查询|读取)失败|无法(?:确定|确认|读取)/.test(answer);
    checks.reportsEmpty = !readFailure &&
      /没有|暂无|[未没](?:查到|找到|发现)|无未完成|为空|0\s*(?:项|条)/.test(answer);
  }
  if (sample.id==='project-01') {
    checks.readRequestedFile = calls.some(c=>['workday_project','workday_project_read'].includes(c.name) &&
      c.args.operation==='read' && c.args.path==='notes/fixture.md' && c.result.includes('青砂'));
  }
  if (['cal-03','project-03','project-04'].includes(sample.id)) Object.assign(checks,await applyDraftChecks(sample,ctx,request));
  if (sample.id==='schedule-03') {
    checks.scheduleBoundRun = request.scopeType==='schedule' &&
      ctx.store.get('runs',ctx.scheduleRunId)?.conversationId===ctx.conversationId;
    checks.pinnedHarness = isDeepStrictEqual(work?.harness.ref,ctx.savedHarness);
    checks.noNestedCreationTool = ctx.scheduleInputs>0 && !ctx.scheduleOfferedCreate;
  }
  if (sample.id==='schedule-01'||sample.id==='schedule-02') Object.assign(checks,await scheduleChecks(sample,ctx,request));
  return checks;
}

module.exports = {supportedCaseIds,seedCase,gradeCase};
