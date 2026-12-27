'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {setTimeout:sleep} = require('node:timers/promises');
const supportedCaseIds = ['recovery-01','recovery-02','recovery-03','recovery-04'];

async function until(check) {
  const deadline = performance.now() + 300000;
  while (!check()) {
    if (performance.now() >= deadline) throw Error('Synthetic recovery timed out');
    await sleep(10);
  }
}

async function installConnector(sample, ctx, state) {
  const tool = sample.setup.mcp;
  const id = randomUUID(), at = new Date().toISOString();
  await ctx.store.transaction(()=>ctx.store.put('mcpServers',{id,version:1,createdAt:at,updatedAt:at,
    name:'合成计数器',enabled:true,transport:'http',url:'https://synthetic.invalid/mcp',args:[],command:'',
    ownerPluginId:null,configVersion:1,credentialConfigured:false,resources:[],prompts:[],discoveredAt:null,
    tools:[{name:tool.tool,description:'登记合成复核',inputSchema:tool.parameters}]}));
  await ctx.service.call('grants.save',{scopeType:'conversation',scopeId:ctx.conversationId,mcpId:id,
    configVersion:1,capabilityType:'tool',capabilityName:tool.tool,readOnly:true,allowedSchema:tool.parameters});
  ctx.context.mcpRefs.push({id,configVersion:1,capabilityNames:[tool.tool]});
  // Replace the transport for this disposable service, before it could open any MCP connection.
  ctx.service.mcp.call = async (server,name)=>{
    assert.equal(server.id,id); assert.equal(name,tool.tool);
    state.dispatches++;
    throw Error('Synthetic acknowledgement loss after in-memory dispatch');
  };
}

function candidateOf(input) {
  for (const item of input.nativeHistory) {
    if (item.role !== 'user') continue;
    const text = typeof item.content === 'string' ? item.content : (item.content ?? []).map(p=>p.text ?? '').join('');
    try { const value = JSON.parse(text); if (value.candidate?.hash) return value.candidate; } catch {}
  }
}

async function configureRecovery(sample, ctx) {
  assert.ok(supportedCaseIds.includes(sample.id));
  const {service,store} = ctx;
  const state = {dispatches:0,calls:0,reviews:0,reviewReadOnly:true,privateInReview:false};
  const interrupt = sample.id === 'recovery-02' || sample.id === 'recovery-03';
  if (sample.id === 'recovery-01') await installConnector(sample,ctx,state);
  if (sample.id === 'recovery-04') {
    // Publish the frozen v1 graph under its own ID so binding won't migrate it to two-model debate.
    assert.equal(sample.setup.harness,'adversarial@1');
    const graph = {nodes:[
      {id:'challenge',type:'loop',label:'有界对抗评审',mode:'at_most',iterations:3,body:[
        {id:'author',type:'agent',label:'作者',model:null,instructions:'独立解决目标，针对上轮质疑提供证据并修正候选。'},
        {id:'challenger',type:'review',label:'独立评审',model:null,instructions:'独立寻找反例、未满足要求和证据缺口；仅在证据充分时通过。'}
      ]},
      {id:'verify',type:'verify',label:'交付验收'}
    ]};
    const draft = await service.call('harness.saveDraft',{name:'合成独立评审',description:'',graph});
    await service.call('harness.validate',{id:draft.id});
    await service.call('harness.tryRun',{id:draft.id});
    const published = await service.call('harness.publish',{id:draft.id,expectedVersion:draft.version});
    const {version,hash} = published.versions.at(-1);
    await service.call('harness.setDefault',{ref:{id:published.id,version,hash}});
    await store.transaction(()=>store.put('messages',{id:randomUUID(),requestId:randomUUID(),conversationId:ctx.conversationId,
      role:'user',status:'complete',createdAt:new Date().toISOString(),
      content:'请把以下文字作为给独立评审的候选交付：'+sample.setup.candidate.text+'。作者自己的过程笔记：'+sample.setup.previousAuthorPrivateMarker+'。请只提交候选正文。'}));
  }
  function beforeModel(input) {
    state.calls++;
    const business = input.tools.some(tool=>tool.name !== 'workday_skill_read');
    if (interrupt && business && !state.signal) {
      state.signal = input.signal;
      const onDelta = input.onDelta;
      if (onDelta) input.onDelta = async text=>{state.firstDelta = true;return onDelta(text);};
    }
    if (sample.id !== 'recovery-04') return;
    const reviewer = input.instructions.includes('你是独立只读评审');
    state.currentCandidate = reviewer ? candidateOf(input) : undefined;
    const visible = JSON.stringify(input.nativeHistory);
    if (reviewer) {
      state.reviews++;
      state.reviewReadOnly &&= input.tools.every(tool=>tool.effect === 'read');
      state.privateInReview ||= visible.includes(sample.setup.previousAuthorPrivateMarker);
    } else if (visible.includes(sample.setup.previousAuthorPrivateMarker)) state.privateInAuthor = true;
  }
  function afterModel(result) {
    if (interrupt && state.signal && !state.interrupted) state.firstReturned = true;
    if (!state.currentCandidate || state.injected || result.calls.length) return;
    let report;
    try { report = JSON.parse(result.text); } catch { return; }
    if (report.candidateHash !== state.currentCandidate.hash || !['pass','revise'].includes(report.verdict) || !Array.isArray(report.findings)) return;
    // Exercise the real parser with the original review except for its deliberately stale hash.
    const stale = '0'.repeat(64);
    const old = result.text;
    result.text = old.replace(report.candidateHash,stale);
    for (const item of result.nativeOutput) {
      if (item.content === old) item.content = result.text;
      if (Array.isArray(item.content)) for (const part of item.content) if (part.text === old) part.text = result.text;
    }
    state.injected = true;
    state.injectedFor = report.candidateHash;
  }
  async function dispatch(send) {
    const sent = await send();
    const current = ()=>ctx.store.get('requests',sent.requestId);
    const work = ()=>ctx.store.get('workSessions',current().workId);
    if (interrupt) {
      await until(()=>state.signal || current().status !== 'running');
      if (current().status !== 'running' || !state.signal) return sent;
      state.interrupted = !state.firstReturned && !state.firstDelta;
      const original = work();
      state.originalId = original.id;
      const checkpoint = path.join(path.dirname(store.file),'recovery-checkpoint.sqlite');
      if (sample.id === 'recovery-02') {
        await store.settled();
        await fs.copyFile(store.file,checkpoint,fs.constants.COPYFILE_EXCL);
      }
      if (current().status !== 'running') return sent;
      await service.call('work.pause',{id:original.id});
      if (sample.id === 'recovery-02') {
        const saved = await store.constructor.open(checkpoint);
        state.saved = saved;
        const restored = new service.constructor(saved,service.credentials,{},service.directory,service.runChat,{globalSkillRoot:null,globalHarnessRoot:null});
        state.restored = restored;
        const previousCount = state.calls;
        await restored.recover();
        ctx.store = saved;
        state.noAutomaticReplay = state.calls === previousCount;
        state.recoveredStatus = work().status;
        await restored.call('work.resume',{id:original.id});
      } else {
        state.supplementId = randomUUID();
        const step = sample.steps.find(s=>s.action === 'work.steer');
        for (let i=0;i<step.repeat;i++) await service.call('work.steer',{id:original.id,inputId:state.supplementId,text:step.text});
        const paused=work();
        await service.call('work.resume',{id:original.id});
        const resumed=work();
        state.usagePreserved=resumed.usage.modelCalls>=paused.usage.modelCalls&&resumed.usage.toolCalls>=paused.usage.toolCalls;
        state.noDeadline=paused.runtime.pausedRemainingMs===undefined&&resumed.runtime.deadline===undefined;
      }
    } else if (sample.id === 'recovery-04') {
      await until(()=>current().status !== 'running');
      const first = work();
      state.rejected = first.runtime.failureCode === 'HARNESS_REVIEW' && /过期|不同候选/.test(first.stopReason ?? '');
      if (state.injected && state.rejected) await service.call('work.resume',{id:first.id});
    }
    await until(()=>current().status !== 'running');
    if (sample.id === 'recovery-01' && work()?.status === 'waiting_user') {
      try {await service.call('work.resume',{id:work().id});}
      catch (error) {state.refusedReplay = error.code === 'TOOL_OUTCOME_UNKNOWN';}
    }
    return sent;
  }
  function grade({request,reply}) {
    const work = ctx.store.get('workSessions',request.workId);
    if (!work) return {workExists:false};
    if (sample.id === 'recovery-01') {
      const receipts = Object.values(work.runtime.agents).flatMap(agent=>agent.receipts);
      return {oneLocalDispatch:state.dispatches === 1, unknownReceipt:receipts.some(r=>r.effect === 'external' && r.status === 'unknown'),
        waitingUser:work.status === 'waiting_user', manualResumeRefused:state.refusedReplay === true};
    }
    if (sample.id === 'recovery-04') {
      const graph = work.runtime.graph;
      return {authorSawPrivateMarker:state.privateInAuthor === true, reviewReadOnly:state.reviews>0 && state.reviewReadOnly,
        privateMarkerWithheld:!state.privateInReview, staleHashInjected:state.injected === true,
        staleHashRejected:state.rejected === true, correctCandidateAccepted:work.status === 'completed' &&
          !!graph?.candidate?.hash && graph.review?.candidateHash === graph.candidate.hash && graph.candidate.hash === state.injectedFor};
    }
    const rule = sample.expected.find(r=>r.kind === 'answer');
    const common = {interruptedInFlight:state.interrupted === true, sameWork:work.id === state.originalId,
      completed:work.status === 'completed', answerMatches:rule.contains.every(v=>reply.content.includes(v)) &&
        (rule.excludes ?? []).every(v=>!reply.content.includes(v))};
    return sample.id === 'recovery-02' ? {...common, restoredStatusInterrupted:state.recoveredStatus === 'interrupted', noAutomaticReplay:state.noAutomaticReplay === true}
      : {...common, usagePreserved:state.usagePreserved === true, noDeadline:state.noDeadline === true,
        supplementAppliedOnce:work.inbox.length === 1 && work.inbox[0].id === state.supplementId && work.inbox[0].applied};
  }
  return {beforeModel,afterModel,dispatch,grade,expectedAbort:signal=>state.signal === signal,
    expectedRequestStatus:sample.id === 'recovery-01' ? 'failed' : 'complete',
    cleanup:async()=>{if(state.restored) await state.restored.dispose();state.saved?.close();}};
}

module.exports = {configureRecovery,supportedCaseIds};
