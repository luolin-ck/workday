'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {parseArgs} = require('node:util');
const frozen = require('./cowork-tool-catalog-cases.json');
const {policies,strategyPlan,dollarBudget}=require('./cowork-strategy-plan.cjs');
const strategyCases=require('./cowork-strategy-cases.cjs');
const {installBudgetTransport,trustedReasoning}=require('./cowork-budget-transport.cjs');

function* comparisons(ids, repeats) {
  for (let trial = 0; trial < repeats; trial++) {
    for (const [index, id] of ids.entries()) {
      const arms = (index + trial) % 2 ? ['compact', 'baseline'] : ['baseline', 'compact'];
      for (const arm of arms) yield {id, trial, arm};
    }
  }
}

function sumUsage(rounds) {
  const usage = {}, reportedRounds = {};
  for (const round of rounds) {
    for (const [field, value] of Object.entries(round ?? {})) {
      if (!Number.isSafeInteger(value) || value < 0) continue;
      usage[field] = (usage[field] ?? 0) + value;
      reportedRounds[field] = (reportedRounds[field] ?? 0) + 1;
    }
  }
  return Object.keys(usage).length ? {usage, reportedRounds} : {usage:null, reportedRounds:null};
}

// Run each arm on the same business morning, preserving real deadlines and timers.
function setScenarioClock(start, monotonic = ()=>performance.now()) {
  const original = Date;
  const offset = monotonic();
  const now = ()=>start + Math.floor(monotonic()-offset);
  globalThis.Date = new Proxy(original, {
    get(target, key) { return key==='now' ? now : Reflect.get(target,key); },
    construct(target,args,newTarget) { return Reflect.construct(target,args.length ? args : [now()],newTarget); },
    apply() { return new original(now()).toString(); },
  });
  return ()=>{globalThis.Date = original;};
}

async function modelConnection(requestedModel) {
  const {DatabaseSync} = require('node:sqlite');
  const {Credentials} = require('../../dist/main/storage/credentials');
  const profile = process.env.WORKDAY_DATA_DIR ? path.resolve(process.env.WORKDAY_DATA_DIR) :
    path.join(os.homedir(), 'Library', 'Application Support', 'WorkDay');
  const db = new DatabaseSync(path.join(profile, 'workday.sqlite'), {readOnly:true});
  let source, model;
  try {
    const setting = db.prepare("SELECT payload FROM settings WHERE id='default'").get();
    model = setting && JSON.parse(setting.payload).model;
    assert.ok(model?.sourceId, 'WorkDay has no default chat model');
    const stored = db.prepare('SELECT payload FROM sources WHERE id=?').get(model.sourceId);
    assert.ok(stored, 'Default WorkDay model source is missing');
    source = JSON.parse(stored.payload);
    if (requestedModel) {
      assert.ok(source.chatModelIds?.includes(requestedModel), 'Model must be enabled for chat on the current default source');
      model = {...model, modelId:requestedModel};
    }
    assert.ok(source.enabled && source.models.some(item=>item.id===model.modelId), 'Selected model is unavailable');
  } finally {
    db.close();
  }
  await fs.access(path.join(profile, 'credentials-private', 'master-key'));
  const credentials = new Credentials(path.join(profile, 'credentials.json'), {isEncryptionAvailable:()=>false});
  await credentials.init();
  return {source, model, credentials};
}

async function runArm(job, connection, budget, reviewPacket, options={}) {
  const {AppService} = require('../../dist/main/service');
  const {Store} = require('../../dist/main/storage/store');
  const {runModelTurn} = require('../../dist/main/chat/model-adapter');
  const {seedCase, gradeCase} = require('./cowork-live-cases.cjs');
  const {source, model, credentials} = connection;
  const sample = [...frozen.cases,...strategyCases.cases].find(c=>c.id===job.id);
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-cowork-eval-')));
  const started = performance.now();
  let store, service, ctx, failure;
  const previousFlag = process.env.WORKDAY_COMPACT_TOOL_CATALOG;
  const guard=options.dollars?installBudgetTransport():undefined,knownOpaque=new Map();
  let requests = 0;
  let cancelledRequests = 0;
  const usageRounds = [],turnStats=[],cacheRounds={hit:0,cold:0,unknown:0};
  let protocolFailures=0,outsideOffered=0,selectionCount=0,connectorChoices=0,mismatchedConnector=0,firstUsefulMs=null,feedbackRounds=0;
  const restoreClock = setScenarioClock(Date.parse(frozen.frozenAt));
  try {
    store = await Store.open(path.join(directory, 'fixture.sqlite'));
    const runModel = async input=>{
      if (budget.remaining === 0) {
        failure = 'REQUEST_BUDGET';
        throw Error('Evaluation request budget exhausted');
      }
      await ctx?.beforeModel?.(input);
      let ticket;
      if(!guard){budget.remaining--;requests++;}
      if(input.instructions.includes('WorkDay resources:'))feedbackRounds++;
      let result;
      const modelStart=performance.now();
      try {
        const send=()=> (options.adapter??runModelTurn)({...input,...(options.maxOutput?{outputLimit:options.maxOutput,reasoningEffort:options.effort}:{})});
        const url=input.baseUrl.replace(/\/+$/,'')+(input.route.protocol==='responses'?'/responses':'/chat/completions');
        result=guard?await guard.run(url,wire=>{
          const body=JSON.parse(wire),limit=body.max_output_tokens??body.max_completion_tokens;
          if(limit!==options.maxOutput)throw Error('OUTPUT_LIMIT_NOT_ENFORCED');
          ticket=options.dollars.start(input,wire,knownOpaque);budget.remaining--;requests++;
        },send):await send();
        if(ticket){options.dollars.settle(ticket,result.usage);trustedReasoning(result.nativeOutput,result.usage?.outputTokens,knownOpaque);}
      }
      catch (error) {
        if(ticket||!guard)cacheRounds.unknown++;
        if(error.code==='MODEL_PROTOCOL')protocolFailures++;
        if(ticket)options.dollars.settle(ticket,undefined);
        if (input.signal.aborted) cancelledRequests++;
        else failure = String(error.message).match(/HTTP\s+\d{3}/)?.[0] ?? error.code ?? 'MODEL_TRANSPORT';
        throw error;
      }
      const available=new Map(input.tools.map(t=>[t.name,t]));
      for(const call of result.calls){selectionCount++;if(!available.has(call.name))outsideOffered++;else if(call.name.startsWith('wd_')){connectorChoices++;if(job.id==='discovery-01'&&!available.get(call.name).description.includes('ledger_lookup_amber'))mismatchedConnector++;}}
      if(options.pin)turnStats.push({...(ticket?{maxReservedInputTokens:ticket.inputCeiling,reservedUSD:ticket.reserve}:{}),schemas:input.tools.length,schemaBytes:Buffer.byteLength(JSON.stringify(input.tools.map(({name,description,parameters})=>({name,description,parameters})))),modelMs:Math.round(performance.now()-modelStart),usage:result.usage??null});
      const cached=result.usage?.cachedInputTokens;
      cacheRounds[cached===undefined?'unknown':cached===0?'cold':'hit']++;
      usageRounds.push(result.usage);
      await ctx?.afterModel?.(result);
      return result;
    };
    process.env.WORKDAY_COMPACT_TOOL_CATALOG = job.arm === 'compact' ? '1' : '0';
    // The test connector never has access to credentials from the user's profile.
    const scopedCredentials={get:key=>key==='source:'+source.id?credentials.get(key):'',configured:key=>key==='source:'+source.id&&credentials.configured(key)};
    service = new AppService(store, scopedCredentials, {}, directory, runModel, {globalSkillRoot:null, globalHarnessRoot:null});
    await store.transaction(()=>{
      store.put('sources', {...source, name:'评测模型', models:source.models.filter(m=>m.id===model.modelId), chatModelIds:[model.modelId]});
      store.put('settings', {id:'knowledge-memory', enabled:false});
    });
    if(options.pin){
      const scope=sample.setup.scope==='schedule'?'schedule':sample.setup.project?'project':'personal';
      await service.call('settings.executionPolicy',{model,scope,policy:job.arm==='baseline'?null:policies[job.arm]});
    }
    ctx = await seedCase(sample, store, service, directory, model);
    const startRun = performance.now();
    let firstTextMs = null;
    const relevantReceipts=new Set((sample.expected??[]).filter(rule=>rule.target==='successfulToolOrder').flatMap(rule=>rule.contains??[]));
    const useful=ctx.usefulReceipt??(tool=>relevantReceipts.has(tool.name));
    service.subscribe(event=>{
      if(firstUsefulMs===null&&event.type==='chatTool'&&event.tool?.status==='success'&&useful(event.tool))firstUsefulMs=Math.round(performance.now()-startRun);
      if (firstTextMs===null && event.type==='chatDelta' && event.text?.trim()) {
        firstTextMs = Math.round(performance.now()-startRun);
      }
    });
    if (ctx.runHostOnly) {
      const checks = await ctx.runHostOnly();
      return {...job, model:model.modelId, protocol:source.protocol, status:'host-only',
        passed:requests===0 && Object.keys(checks).length>0 && Object.values(checks).every(ok=>ok===true),
        checks, requests, elapsedMs:Math.round(performance.now()-startRun), ...sumUsage(usageRounds), failure:failure ?? null};
    }
    const send = ()=>service.call('chat.send', {conversationId:ctx.conversationId, text:sample.prompt, model, context:ctx.context});
    const sent = ctx.dispatch ? await ctx.dispatch(send) : await send();
    let request;
    do {
      await new Promise(resolve=>setTimeout(resolve, 100));
      request = ctx.store.get('requests', sent.requestId);
      if (performance.now()-startRun > 300000) throw Error('Evaluation task exceeded five minutes');
    } while (request.status==='running');
    const reply = ctx.store.get('messages', request.assistantMessageId);
    const checks = await gradeCase(sample, ctx, request, reply);
    const elapsedMs = Math.round(performance.now()-startRun);
    const passed = request.status===(ctx.expectedRequestStatus ?? 'complete') && Object.keys(checks).length>0 && Object.values(checks).every(ok=>ok===true);
    const toolCalls = ctx.store.list('workSessions').reduce((total,work)=>total+work.usage.toolCalls,0);
    const reviewId = reviewPacket ? await reviewPacket.add(sample,ctx,request,reply) : undefined;
    const work=request.workId?ctx.store.get('workSessions',request.workId):undefined;
    const observed=strategyCases.capabilities(work);
    const wantsDiscovery=job.id==='discovery-01'&&policies[job.arm]?.discovery;
    const wantsMemory=job.id==='long-01'&&policies[job.arm]?.memory;
    const strategyExercised=(!wantsDiscovery||observed.discoveryCalls>0)&&(!wantsMemory||observed.pageReads>0&&observed.acceptedFolds>0)&&(!policies[job.arm]?.feedback||feedbackRounds>0);
    return {...job, model:model.modelId, protocol:source.protocol, status:request.status, passed, checks, requests, cancelledRequests,
      ...(options.pin?{mode:options.adapter?'offline-fixture':'live',cacheRounds,cacheStratum:cacheRounds.unknown?'incomplete':cacheRounds.hit&&cacheRounds.cold?'mixed':cacheRounds.hit?'reported-hit':'reported-zero-hit',selectionCount,outsideOffered,protocolFailures,connectorChoices,mismatchedConnector,wrongConnectorShare:!protocolFailures&&job.id==='discovery-01'&&connectorChoices?mismatchedConnector/connectorChoices:null,firstUsefulReceiptMs:firstUsefulMs,firstVerifiedDeliveryMs:passed?elapsedMs:null,feedbackRounds,turnStats,strategyExercised,...observed}:{}),
      toolCalls,firstTextMs,elapsedMs,...(reviewId ? {reviewId} : {}),
      ...sumUsage(usageRounds), failure:failure ?? null};
  } catch (error) {
    return {...job, model:model.modelId, protocol:source.protocol, status:'error', passed:false, requests, cancelledRequests,
      elapsedMs:Math.round(performance.now()-started), ...sumUsage(usageRounds), failure:failure ?? error.code ?? 'EVAL_FIXTURE_OR_TIMEOUT'};
  } finally {
    guard?.restore();
    restoreClock();
    if (previousFlag===undefined) delete process.env.WORKDAY_COMPACT_TOOL_CATALOG;
    else process.env.WORKDAY_COMPACT_TOOL_CATALOG = previousFlag;
    try {
      try { await ctx?.cleanup?.(); } finally { await service?.dispose(); }
    } finally {
      try { store?.close(); } finally { await fs.rm(directory, {recursive:true, force:true}); }
    }
  }
}

async function main() {
  const {values} = parseArgs({options:{
    live:{type:'boolean'}, cases:{type:'string'}, model:{type:'string'},
    repeats:{type:'string', default:'1'}, 'max-calls':{type:'string', default:'40'}, 'review-dir':{type:'string'}
  }});
  if (!values.live) {
    console.log('Use --live --cases cal-01,artifact-01 to run paired synthetic tasks on the WorkDay default connection. Optional: --model ID --repeats N --max-calls N --review-dir DIR.');
    return;
  }
  const {supportedCaseIds} = require('./cowork-live-cases.cjs');
  const ids = values.cases==='all' ? frozen.cases.map(sample=>sample.id) : (values.cases ?? 'cal-01').split(',');
  const repeats = Number(values.repeats), budget = {remaining:Number(values['max-calls'])};
  assert.ok(ids.length===new Set(ids).size && ids.every(id=>supportedCaseIds.includes(id)), 'Choose supported cases: '+supportedCaseIds.join(', '));
  assert.ok(Number.isSafeInteger(repeats) && repeats>0 && Number.isSafeInteger(budget.remaining) && budget.remaining>0, 'Positive integer repeats and API call budget required');
  const connection = await modelConnection(values.model);
  const reviewPacket = values['review-dir'] ? await require('./cowork-blind-packet.cjs').openBlindPacket(values['review-dir']) : undefined;
  const {Settings} = require('luxon');
  Settings.defaultZone = frozen.timezone;
  Settings.now = ()=>Date.now();
  for (const job of comparisons(ids, repeats)) {
    if (budget.remaining===0) {console.error('Evaluation request limit reached'); process.exitCode=2; break;}
    const result = await runArm(job, connection, budget, reviewPacket);
    console.log(JSON.stringify(result));
    if (!result.passed) process.exitCode=1;
    if (result.status==='error' || (result.failure && !result.usage)) break;
  }
}

module.exports = {comparisons, sumUsage, setScenarioClock,runArm,modelConnection, strategyPlan,dollarBudget};
if (require.main===module) main().catch(error=>{
  console.error(error.code==='ERR_ASSERTION' ? error.message : error.code ?? error.name ?? 'Evaluation setup failed');
  process.exitCode=2;
});
