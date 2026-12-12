import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import { expect, it } from 'vitest';
const {freeze, blind, score, signTest} = require('../../scripts/evaluation/handbook.cjs');

const cli = path.resolve('scripts/evaluation/handbook.cjs');
it('when no real data is supplied the evaluation reports pending with zero audited tasks', () => {
  const run = spawnSync(process.execPath, [cli, 'status'], {encoding:'utf8'});
  expect(run.stdout).toContain('"stage": "pending"');
  expect(JSON.parse(run.stdout).knownTasks).toBe(0);
  expect(run.status).toBe(0);
});

const old = '2026-01-01T00:00:00Z', now = '2026-03-01T00:00:00Z';
const ref = {id:'ref1', at:old, groups:['source-group'], text:'报表的可用信息'};
const config = {synthetic:true, frozenAt:'2026-02-01T00:00:00Z', model:'fixed@1', domain:'周报', rubric:'所有适用节点均须通过',
  budgetBytes:3000, versions:{retrieval:'frozen-r', generic:'frozen-c', personal:'frozen-d'}, development:['development'],
  calibration:[{group:'cal',aliases:['chat-cal'],at:old,probe:'报表校验',divergent:true,passed:{A:false,B:true,C:false}}],
  memory:{B:[ref],C:[{...ref,id:'generic',groups:[]}],D:[{...ref,id:'personal',
    evidence:[{id:'c1',at:old,group:'source-group',role:'user',quote:'经用户确认的依据'}]}]},
  grayPlan:{allocation:'同期按任务族区组随机',exit:'交付质量下降即暂停',owner:'试点评审人',errorBounds:'试点预设质量损失上限 0'}};
function task(i:number) {
  const first={at:now,visible:[{at:now,text:'报表 '+i}],acceptable:['核对原始数据']};
  return {group:'test-'+i,aliases:['continuation-'+i],openedAt:now,family:'报表',prompted:false,corrected:false,
    divergent:true,shouldUse:i%2===1,nodes:{first,branch:null,recovery:null,stop:null}};
}
const adapter = (p:{task:string;references:string[]}) => ({answer:'答复 '+p.references.join(' '),called:Number(p.task.split(' ')[1])%2===1});
function reviewed(n=40) {
  const lock=freeze(config);
  const {key,packet}=blind(lock,Array.from({length:n},(_,i)=>task(i)),adapter);
  for(let i=0;i<n;i++)for(const a of packet.tasks[i].answers){
    const arm=key.groups[i].slots[a.id].arm;
    a.accepted.first=arm==='D'||i%2===0;
    a.preferred=arm==='D';
    if(arm==='D') a.audits=[{stage:'first',referenceId:'personal',sourceId:'c1',quote:a.outputs.first,p0:false}];
  }
  return {lock,key,packet};
}
it('preselects the calibration winner, blinds the four arms, and scores true denominators for one paired unit per deliverable',()=>{
  const {lock,key,packet}=reviewed();
  expect(lock.baseline).toBe('B');
  const answers=packet.tasks[0].answers;
  expect(new Set(answers.map((a:{id:string})=>a.id)).size).toBe(4);
  expect(answers.every((a:object)=>!('arm' in a))).toBe(true);
  expect(packet.tasks[0].sources).toHaveLength(1);
  const byArm=Object.fromEntries(answers.map((a:{id:string;outputs:{first:string}})=>[key.groups[0].slots[a.id].arm,a.outputs.first]));
  expect(byArm.A).not.toContain('报表的可用信息');expect(byArm.D).toContain('经用户确认的依据');
  const report=score(lock,key,packet);
  expect(report).toMatchObject({stage:'synthetic',simulatedStage:'pilot-ready',knownTasks:40,wins:20,losses:0,
    falsePositive:{n:0,d:20},falseNegative:{n:0,d:20},attribution:{n:0,d:40}});
  expect(report.p).toBeCloseTo(2**-20,12);
  expect(signTest(1000,1000)).toBeGreaterThan(.5);
});
it('blocks overlap and future messages and withholds prompted and corrected tasks from independent replication',()=>{
  const lock=freeze(config);
  expect(()=>blind(lock,[{...task(1),aliases:['chat-cal']}],adapter)).toThrow(/重合/);
  expect(()=>blind(lock,[task(1),{...task(1),group:'copy',aliases:[]}],adapter)).toThrow(/同一份决策材料/);
  const future=task(2);future.nodes.first.visible[0].at='2027-01-01T00:00:00Z';
  expect(()=>blind(lock,[future],adapter)).toThrow(/未来/);
  const {key,packet}=blind(lock,[{...task(1),prompted:true},{...task(2),corrected:true}],adapter);
  const r=score(lock,key,packet);
  expect(r.excluded).toHaveLength(2);expect(r.knownTasks).toBe(0);
  expect(r.falsePositive.rate).toBeNull();expect(r.simulatedStage).toBe('pending');
});
it('preserves unknown decisions, blocks even one severe attribution, and detects changed blind outputs',()=>{
  const {lock,key,packet}=reviewed();
  packet.tasks[0].answers[0].accepted.first=null;
  expect(score(lock,key,packet).unknownTasks).toBe(1);
  const audited=packet.tasks[0].answers.find((a:{audits:unknown[]})=>a.audits.length>0);
  audited.audits[0].p0=true;
  expect(score(lock,key,packet).simulatedStage).toBe('blocked-attribution');
  packet.tasks[0].answers[0].outputs.first='篡改答复';
  expect(()=>score(lock,key,packet)).toThrow(/不一致/);
});
it('requires balanced contemporary gray groups, fewer corrections and preserved delivery before expansion review',()=>{
  const {lock,key,packet}=reviewed();
  const rows=Array.from({length:200},(_,i)=>({group:'gray-'+i,family:'报表',block:'2026-W12',at:now,
    arm:i%2?'D':'B',corrections:i%2?0:1,delivered:true,p0:0}));
  expect(score(lock,key,packet,rows.slice(1)).simulatedStage).toBe('pilot-only');
  expect(score(lock,key,packet,rows).simulatedStage).toBe('expansion-review');
  rows[1].delivered=false;expect(score(lock,key,packet,rows).simulatedStage).toBe('hold-or-rollback');
  rows[0].p0=1;expect(score(lock,key,packet,rows).simulatedStage).toBe('blocked-attribution');
});
it('the supplied model adapter accepts only selected references actually offered for this arm',async()=>{
  const {evaluatePrompt}=require('../../scripts/evaluation/workday-model.cjs');
  const input={model:'frozen-model',task:'合成任务',instructions:'测试',references:['[r1] 合成参考']};
  const run=async()=>({text:JSON.stringify({answer:'先核对口径',usedReferenceIds:['r1']})});
  expect(await evaluatePrompt(input,{WORKDAY_EVAL_BASE_URL:'http://127.0.0.1:4411'},run)).toEqual({answer:'先核对口径 [r1]',called:true});
  await expect(evaluatePrompt({...input,references:[]},{WORKDAY_EVAL_BASE_URL:'http://127.0.0.1:4411'},run)).rejects.toThrow(/引用/);
});
it('runs freeze, blind and score as separate local processes without exposing arm names to reviewers',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workday-handbook-eval-'));
  try {
    fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify(config));
    fs.writeFileSync(path.join(dir,'tasks.json'),JSON.stringify([task(1)]));
    fs.writeFileSync(path.join(dir,'fixture.cjs'),'console.log(JSON.stringify({answer:"合成答复",called:false}));');
    function run(...args:string[]) {
      const result=spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:'utf8'});
      expect(result.status,result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    }
    expect(run('freeze','config.json','frozen.json').baseline).toBe('B');
    expect(run('blind','frozen.json','tasks.json','fixture.cjs','blind-run').tasks).toBe(1);
    const packet=JSON.parse(fs.readFileSync(path.join(dir,'blind-run/review.json'),'utf8'));
    expect(packet.tasks[0].answers).toHaveLength(4);
    expect(run('score','frozen.json','blind-run/key.json','blind-run/review.json')).toMatchObject({stage:'synthetic',knownTasks:0,unknownTasks:1});
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
it('cannot manufacture audit coverage by assigning arbitrary IDs to one answer',()=>{
  const {lock,key,packet}=reviewed();
  for(const t of packet.tasks) for(const a of t.answers) a.audits=[];
  const one=packet.tasks[0].answers.find((a:{id:string})=>key.groups[0].slots[a.id].arm==='D');
  one.audits=Array.from({length:30},(_,i)=>({id:'invented-'+i,p0:false}));
  expect(()=>score(lock,key,packet)).toThrow();
  one.audits=Array(30).fill({stage:'first',referenceId:'personal',sourceId:'c1',quote:one.outputs.first,p0:false});
  expect(score(lock,key,packet).attribution.d).toBe(1);
  one.audits[0]={stage:'first',referenceId:'personal',sourceId:'absent',quote:one.outputs.first,p0:false};
  expect(()=>score(lock,key,packet)).toThrow(/实际展示/);
});
it('revalidates raw task identity, timelines and four unique arms even with new checksums',()=>{
  const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  function reseal(key:ReturnType<typeof blind>['key'],packet:ReturnType<typeof blind>['packet']) {
    const {packetHash,...sealed}=key;
    packet.keyHash=hash(sealed);
    key.packetHash=hash({fingerprint:packet.fingerprint,keyHash:packet.keyHash,domain:packet.domain,rubric:packet.rubric,
      tasks:packet.tasks.map((t:{group:string;family:string;nodes:unknown;sources:unknown;answers:{id:string;outputs:unknown}[]})=>
        ({group:t.group,family:t.family,nodes:t.nodes,sources:t.sources,answers:t.answers.map(a=>({id:a.id,outputs:a.outputs}))}))});
  }
  const {lock,key,packet}=reviewed();
  const source=key.inputs[0].nodes.first.visible[0];
  source.at='2030-01-01T00:00:00Z';reseal(key,packet);
  expect(()=>score(lock,key,packet)).toThrow(/未来/);
  source.at=now;key.inputs[0].aliases.push('development');reseal(key,packet);
  expect(()=>score(lock,key,packet)).toThrow(/重合/);
  key.inputs[0].aliases.pop();key.groups[0].slots[packet.tasks[0].answers[0].id].arm=key.groups[0].slots[packet.tasks[0].answers[1].id].arm;
  reseal(key,packet);expect(()=>score(lock,key,packet)).toThrow(/唯一实验组/);
});
it('requires usable frozen comparison arms for real calibration and holdout groups',()=>{
  const real={...config,synthetic:false};
  expect(()=>freeze({...real,memory:{...real.memory,C:[]}})).toThrow(/B\/C/);
  expect(()=>freeze({...real,calibration:real.calibration.map(r=>({...r,divergent:false}))})).toThrow(/分歧/);
  expect(()=>freeze({...real,route:{sourceId:'p',sourceVersion:1,modelId:'other'}})).toThrow(/路由/);
  const lock=freeze(real), missed=task(1);
  missed.nodes.first.visible[0].text='quasar';
  const {key,packet}=blind(lock,[missed],adapter);
  for(const a of packet.tasks[0].answers) a.accepted.first=true;
  expect(score(lock,key,packet)).toMatchObject({stage:'pending',baselineCoverage:{B:{n:0,d:1},C:{n:0,d:1}}});
});
