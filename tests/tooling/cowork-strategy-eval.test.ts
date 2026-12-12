import {expect,it} from 'vitest';
const runner=require('../../scripts/evaluation/cowork-tool-catalog-live.cjs');
const tariff={input:8,output:40,cachedInput:0.4,window:100000,source:'synthetic',asOf:'2026-12-07'};
it('counterbalances all policy arms with a reproducible seed for every model and task',()=>{
 const args=[['discovery-01','long-01'],['A','B'],['baseline','discovery','feedback','memory','combined'],3];
 const plan=[...runner.strategyPlan(...args,1234)];
 expect(plan).toHaveLength(60);
 expect([...runner.strategyPlan(...args,1234)]).toEqual(plan);
 expect([...runner.strategyPlan(...args,5678)]).not.toEqual(plan);
 for(let i=0;i<plan.length;i+=5){const block=plan.slice(i,i+5);expect(new Set(block.map(x=>x.arm)).size).toBe(5);expect(new Set(block.map(x=>[x.id,x.trial,x.model].join())).size).toBe(1);}
});
it('reserves the worst configured cost before each send and freezes on missing or inconsistent usage',()=>{
 const reserve=runner.dollarBudget(1,3,{A:tariff},200);
 const input={nativeHistory:[{role:'user',content:'synthetic'}],instructions:'foo',tools:[],route:{modelId:'A'}};
 const ticket=reserve.start(input);
 expect(reserve.heldUSD).toBeGreaterThan(0);
 reserve.settle(ticket,{inputTokens:500,cachedInputTokens:0,outputTokens:100});
 expect(reserve.spentUSD).toBeCloseTo(.008);
 const unknown=reserve.start(input);reserve.settle(unknown,undefined);
 expect(reserve.stopped).toBeTruthy();expect(reserve.heldUSD).toBeGreaterThan(0);
 expect(()=>reserve.start(input)).toThrow();
 const tiny=runner.dollarBudget(.000001,1,{A:tariff},128);
 expect(()=>tiny.start(input)).toThrow();expect(tiny.calls).toBe(0);
});
it('uses tasks as independent units, flags missing pair/charge/safety coverage and preserves the baseline for screening data',()=>{
 const {report}=require('../../scripts/evaluation/cowork-strategy-report.cjs');
 const rows:any[]=[{type:'plan',mode:'live',seed:1,repeats:3,models:['A'],arms:['baseline','combined'],cases:['x','y']}];
 for(const id of ['x','y'])for(let trial=0;trial<3;trial++)for(const arm of ['baseline','combined']){
  rows.push({type:'result',id,trial,arm,model:'A',requests:1,status:'complete',passed:true,checks:{},elapsedMs:arm==='baseline'?100:75,estimatedUSDPerAttempt:0.01,completePrices:arm==='baseline',strategyExercised:true});
 }
 const item=report(rows).results[0];expect(item.uniqueTasks).toBe(2);expect(item.pairs).toBe(6);
 expect(item.completionDifferencePP).toBe(0);expect(item.taskInterval95PP[0]).toBeLessThan(-3);
 expect(item.decision).toBe('hold');expect(item.missingChecks).toContain('safety');expect(item.missingChecks).toContain('costCoverage');
 rows.pop();expect(report(rows).results[0].missingChecks).toContain('pairs');
});
it('reserves against the actual text payload before send and rejects unbounded or oversized inputs without consuming calls',()=>{
 const tariffs=require('../../scripts/evaluation/cowork-openai-standard-2026-12-07.json');
 const model='gpt-6.2-astra',input={route:{modelId:model},tools:[],nativeHistory:[]};
 const budget=runner.dollarBudget(1,3,tariffs,1024,{inputCap:64000});
 const wire=JSON.stringify({model,input:[{role:'user',content:'你好'}],store:false,tools:[]});
 const ticket=budget.start(input,wire);
 expect(ticket.inputCeiling).toBeLessThan(9000);expect(ticket.reserve).toBeLessThan(.3);
 budget.settle(ticket,{inputTokens:100,cachedInputTokens:3,outputTokens:10});
 const limited=runner.dollarBudget(1,3,tariffs,1024,{inputCap:64000});
 expect(()=>limited.start(input,JSON.stringify({model,input:[{type:'input_file',file_id:'remote'}]}))).toThrow();
 expect(limited.calls).toBe(0);
 const large=runner.dollarBudget(1,3,tariffs,1024,{inputCap:64000});
 expect(()=>large.start(input,JSON.stringify({model,input:[{role:'user',content:'a'.repeat(65000)}]}))).toThrow();expect(large.calls).toBe(0);
});

it('intercepts the exact adapter body, recognizes only its own reasoning replay, and blocks a second dispatch',async()=>{
 const {runModelTurn}=await import('../../src/main/chat/model-adapter');
 const {installBudgetTransport,trustedReasoning}=require('../../scripts/evaluation/cowork-budget-transport.cjs');
 const tariffs=require('../../scripts/evaluation/cowork-openai-standard-2026-12-07.json');
 const saved=globalThis.fetch,packets:string[]=[];
 const response={id:'r',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'ok'}]}],usage:{input_tokens:530,output_tokens:5,input_tokens_details:{cached_tokens:0}}};
 globalThis.fetch=async(_url,init)=>{packets.push(String(init?.body));return new Response(JSON.stringify(response));};
 const guard=installBudgetTransport(),route={sourceId:'synthetic',sourceVersion:1,modelId:'gpt-6.2-astra',protocol:'responses' as const};
 const input={route,baseUrl:'https://fixture.invalid/v1',secret:'',instructions:'本地夹具',nativeHistory:[{role:'user',content:'测试'}],messages:[],tools:[],outputLimit:800,signal:new AbortController().signal};
 const budget=runner.dollarBudget(1,1,tariffs,800,{inputCap:64000});let captured='',ticket:any;
 try{
  const run=()=>guard.run(input.baseUrl+'/responses',(body:string)=>{captured=body;ticket=budget.start(input,body);},()=>runModelTurn(input));
  const result=await run();expect(packets).toEqual([captured]);expect(JSON.parse(captured)).toMatchObject({max_output_tokens:800,service_tier:'default'});
  budget.settle(ticket,result.usage);await expect(run()).rejects.toThrow();expect(packets).toHaveLength(1);
  const known=new Map(),item={type:'reasoning',id:'r1',encrypted_content:'fixed-synthetic-blob'};
  const wire=JSON.stringify({model:route.modelId,input:[item],tools:[]});
  const fresh=()=>runner.dollarBudget(1,1,tariffs,800,{inputCap:64000});
  expect(()=>fresh().start(input,wire,known)).toThrow(/UNVERIFIED_REASONING/);
  trustedReasoning([item],300,known);expect(fresh().start(input,wire,known).inputCeiling).toBeGreaterThan(4350);
 } finally {guard.restore();globalThis.fetch=saved;}
});

it('records unpriced requests without stopping the next arm in uncapped mode',()=>{
 const {usageLedger}=require('../../scripts/evaluation/cowork-strategy-plan.cjs');
 const ledger=usageLedger({A:tariff}),input={route:{modelId:'A'}};
 ledger.settle(ledger.start(input),undefined);
 ledger.settle(ledger.start(input),{inputTokens:125,cachedInputTokens:25,outputTokens:3});
 expect(ledger.calls).toBe(2);expect(ledger.unpricedRequests).toBe(1);
 expect(ledger.stopped).toBeNull();expect(ledger.spentUSD).toBeCloseTo(.00093);
});
it('resumes identical matrix items, probes existing jobs and retains unknown dispatches',()=>{
 const {groupPlan,jobKey,recover,infraStop}=require('../../scripts/evaluation/cowork-strategy-matrix.cjs');
 const plan=[...runner.strategyPlan(['x','y'],['A','B'],['baseline','compact','memory'],3,23)];
 const probe=groupPlan(plan,true).flat();
 expect(probe).toHaveLength(2);expect(new Set(probe.map((j:any)=>j.model)).size).toBe(2);
 expect(probe.every((p:any)=>plan.some(j=>jobKey(j)===jobKey(p)))).toBe(true);
 expect(groupPlan(plan,false).every((g:any)=>g.length===3)).toBe(true);
 expect(recover(plan[0]).status).toBe('ambiguous');
 expect(infraStop({failure:'HTTP 401'})).toBe(true);expect(infraStop({failure:'MODEL_PROTOCOL'})).toBe(false);
});

it('reports paired elapsed and useful-receipt tails, partial token coverage and scripted actions separately from human intervention',()=>{
 const {report}=require('../../scripts/evaluation/cowork-strategy-report.cjs');
 const plan={type:'plan',mode:'live',seed:1,repeats:1,models:['A'],arms:['baseline','combined'],cases:['artifact-03','recovery-03','schedule-04']};
 const rows=plan.arms.flatMap(arm=>plan.cases.map((id,i)=>({type:'result',id,trial:0,arm,model:'A',requests:i===2?0:2,status:i===2?'host-only':'complete',passed:true,checks:{supplementApplied:true,supplementAppliedOnce:true},elapsedMs:100+i*100,firstUsefulReceiptMs:i===0?20:null,usage:{inputTokens:41,outputTokens:4},reportedRounds:{inputTokens:1,outputTokens:1},toolCalls:1,completePrices:false,estimatedUSDPerAttempt:.03,strategyExercised:true})));
 const result=report([plan,...rows]).results[0],m=result.candidateMetrics;
 expect(m.usefulReceiptP95).toBe(20);expect(m.usefulReceiptObserved).toBe(1);
 expect(m.modelRequests).toBe(4);expect(m.toolCalls).toBe(2);expect(m.tokens.inputTokens).toEqual({total:82,reportedRequests:2});
 expect(m.usdPerStartedTask).toBeNull();expect(m.knownEstimatedUSD).toBe(.06);
 expect(m.humanInterventions).toBeNull();expect(m.fixtureOperatorStepsPlanned).toBe(5);
 expect(result.byFamily.map((v:any)=>v.family)).toEqual(['artifact','recovery']);
});
