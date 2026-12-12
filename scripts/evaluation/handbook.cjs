const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomBytes, randomInt} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {z} = require('zod');

const arms = ['A', 'B', 'C', 'D'];
const stages = ['first', 'branch', 'recovery', 'stop'];
const text = z.string().trim().min(1);
const stamp = z.string().datetime({offset: true});
const grade = z.boolean().nullable();
const citation = z.object({id:text, at:stamp, group:text, role:z.enum(['user','assistant','tool']), quote:text}).strict();
const reference = z.object({id:text.regex(/^[^\[\]\r\n]+$/u), at:stamp, groups:z.array(text), text, evidence:z.array(citation).default([])}).strict();
const calibration = z.object({group: text, aliases: z.array(text), at: stamp, probe:text.optional(), divergent:z.boolean().optional(),
  passed: z.object({A:z.boolean(), B:z.boolean(), C:z.boolean()}).strict()}).strict();
const configSchema = z.object({
  synthetic:z.boolean(), frozenAt:stamp, model:text, domain:text, rubric:text, budgetBytes:z.number().int().positive(),
  route:z.object({sourceId:text,sourceVersion:z.number().int().positive(),modelId:text}).strict().optional(),
  versions:z.object({retrieval:text, generic:text, personal:text}).strict(), development:z.array(text),
  calibration:z.array(calibration).min(1),
  memory:z.object({B:z.array(reference), C:z.array(reference), D:z.array(reference)}).strict(),
  grayPlan:z.object({allocation:text, exit:text, owner:text, errorBounds:text}).strict().nullable()
}).strict();
const nodeSchema = z.object({at:stamp, visible:z.array(z.object({at:stamp,text}).strict()).min(1), acceptable:z.array(text)}).strict().nullable();
const taskSchema = z.object({group:text, aliases:z.array(text), openedAt:stamp, family:text,
  prompted:z.boolean(), corrected:z.boolean(), divergent:z.boolean(), shouldUse:grade,
  nodes:z.object(Object.fromEntries(stages.map(k=>[k,nodeSchema]))).strict()
}).strict();
const answerSchema = z.object({answer:text,called:z.boolean()}).strict();
const auditSchema = z.object({stage:z.enum(stages), referenceId:text.nullable(), sourceId:text.nullable(), quote:text, p0:z.boolean()}).strict();
const graySchema = z.array(z.object({group:text, aliases:z.array(text).default([]), family:text, block:text, arm:z.enum(arms), at:stamp,
  corrections:z.number().int().nonnegative(), delivered:z.boolean(), p0:z.number().int().nonnegative()}).strict());
const limits = {tasks:30, eachRoute:12, divergence:8, audits:30, unknownRate:.2, gain:.05, p:.05,
  falsePositive:.10, falseNegative:.15, grayPerArm:100};
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const date = s => new Date(s).getTime();
const check = (valid, message) => {if (!valid) throw new Error(message);};
const count = (rows, test) => rows.filter(test).length;
const ratio = (n,d) => ({n,d,rate:d ? n/d : null});
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value,null,2)+'\n', {flag:'wx', mode:0o600});

function freeze(input) {
  const config = configSchema.parse(input);
  check(!config.route||config.model===config.route.modelId,'冻结的模型 ID 与试用路由不符');
  const seen = new Set(config.development);
  for (const row of config.calibration) {
    check(date(row.at) <= date(config.frozenAt), '校准发生在冻结之后');
    for (const id of new Set([row.group,...row.aliases])) {
      check(!seen.has(id), '开发与校准组重复，或一个交付物被重复计数');
      seen.add(id);
    }
  }
  const citations=new Map();
  for (const [arm, refs] of Object.entries(config.memory)) for (const ref of refs) {
    check(date(ref.at)<=date(config.frozenAt), '冻结的记忆含未来资料');
    check(arm==='C'||ref.groups.length, '历史资料缺少交付物分组');
    check(arm!=='D'||ref.evidence.length, '个人手册需要可核查的原话');
    for(const src of ref.evidence) {
      check(ref.groups.includes(src.group) && date(src.at)<=date(ref.at), '引文时点或交付物与资料不符');
      check(!citations.has(src.id)||citations.get(src.id)===digest(src), '同一引文 ID 指向不同原文');
      citations.set(src.id,digest(src));
    }
  }
  for (const refs of Object.values(config.memory)) check(new Set(refs.map(r=>r.id)).size===refs.length,'同一实验组的参考条目 ID 必须唯一');
  if(!config.synthetic) {
    const calibrationGroups=new Set(config.calibration.flatMap(t=>[t.group,...t.aliases]));
    check(Object.values(config.memory).flat().every(r=>r.groups.every(id=>!calibrationGroups.has(id))), '真实校准交付物已进入对照或手册资料');
    check(config.calibration.some(t=>t.divergent), '真实校准集缺少预标的领域分歧任务');
    for(const t of config.calibration) {
      check(t.probe && typeof t.divergent==='boolean','真实校准任务缺少当时的任务文本或分歧标注');
      for(const arm of ['B','C']) {
        const node={at:t.at,visible:[{at:t.at,text:t.probe}]};
        check(promptFor(config,arm,node,new Map()).references.length>0,'真实校准的 B/C 缺少当时可检索的参考');
      }
    }
  }
  const scores = Object.fromEntries(arms.slice(0,3).map(arm=>[arm,count(config.calibration,t=>t.passed[arm])]));
  const baseline = arms.slice(0,3).sort((a,b)=>scores[b]-scores[a])[0];
  check(config.synthetic||scores[baseline]>0,'真实校准未选出有成功记录的基线');
  const body = {format:2, config, limits, baseline, calibrationPasses:scores};
  return {...body, fingerprint:digest(body)};
}
function verify(lock) {
  const rebuilt = freeze(lock.config);
  check(JSON.stringify(lock) === JSON.stringify(rebuilt), '冻结文件或评测阈值已改变');
}
function terms(s) {
  return new Set([...new Intl.Segmenter('zh', {granularity:'word'}).segment(s.toLowerCase())].filter(v=>v.isWordLike).map(v=>v.segment));
}
function promptFor(config, arm, node, sources, shown=[]) {
  const visible = node.visible.map(x=>x.text).join('\n');
  const words = terms(visible);
  const ref = (config.memory[arm] ?? []).map((r,i)=>({r,i,score:[...terms(r.text)].filter(w=>words.has(w)).length}))
    .filter(row=>date(row.r.at)<=date(node.at)&&row.score>0).sort((a,b)=>b.score-a.score || a.i-b.i);
  const rules = '根据任务当时可见的资料给出下一步、公开依据及停止条件。若有适用的参考资料，可引用并说明。';
  const size = Buffer.byteLength(rules) + Buffer.byteLength(visible);
  check(size <= config.budgetBytes, '当前任务前缀超过所有组共同预算');
  const memory = [];
  let used = size;
  for (const {r} of ref) {
    const entry='['+r.id+'] '+r.text+r.evidence.map(s=>'\n['+s.id+'] '+s.role+' '+s.quote).join('');
    const bytes = Buffer.byteLength(entry)+1;
    if (used + bytes > config.budgetBytes) continue;
    memory.push(entry); used += bytes;
    shown.push(r);
    for(const source of r.evidence) sources.set(source.id,source);
  }
  return {model:config.model, instructions:rules, task:visible, references:memory};
}
function shuffle(list) {
  for (let i=list.length-1;i>0;i--) {
    const j=randomInt(i+1); [list[i],list[j]]=[list[j],list[i]];
  }
  return list;
}
function immutable(packet) {
  return {fingerprint:packet.fingerprint, keyHash:packet.keyHash, domain:packet.domain, rubric:packet.rubric,
    tasks:packet.tasks.map(t=>({group:t.group, family:t.family, nodes:t.nodes, sources:t.sources,
    answers:t.answers.map(a=>({id:a.id, outputs:a.outputs}))}))};
}
function validateCohort(cfg, input) {
  const tasks = z.array(taskSchema).parse(input), known = new Set([...cfg.development,
    ...cfg.calibration.flatMap(t=>[t.group,...t.aliases]), ...Object.values(cfg.memory).flat().flatMap(r=>r.groups)]);
  const used = new Set(), transcripts=new Set(), excluded=[], included=[];
  for (const task of tasks) {
    const ids = new Set([task.group,...task.aliases]);
    check(![...ids].some(id=>known.has(id)||used.has(id)), '测试交付物与开发、校准、记忆或其他测试组重合，必须重新留出任务');
    for (const id of ids) used.add(id);
    check(date(task.openedAt)>date(cfg.frozenAt), '测试交付物在冻结前已经出现');
    let previous=date(task.openedAt);
    for (const node of stages.map(k=>task.nodes[k]).filter(Boolean)) {
      check(date(node.at)>=date(task.openedAt) && node.visible.every(s=>date(s.at)<=date(node.at)), '测试节点看到了未来资料或早于任务');
      check(date(node.at)>=previous, '决策节点时序颠倒'); previous=date(node.at);
    }
    if (task.prompted || task.corrected) excluded.push({group:task.group, aliases:task.aliases, reason:task.corrected ? 'regression':'prompted'});
    else {
      const prefix=stages.map(stage=>task.nodes[stage]?.visible.map(m=>m.text.normalize('NFKC').replace(/\s+/g,' ').trim())??null);
      if(prefix.some(Boolean)) {
        const signature=digest(prefix);
        check(!transcripts.has(signature),'不同交付物重复使用了同一份决策材料');transcripts.add(signature);
      }
      included.push(task);
    }
  }
  return {tasks,included,excluded};
}
function blind(lock, input, invoke) {
  verify(lock);
  const cfg=lock.config, {tasks,included,excluded}=validateCohort(cfg,input);
  const key={fingerprint:lock.fingerprint, inputs:tasks, excluded, groups:[]};
  const packet={fingerprint:lock.fingerprint, domain:cfg.domain, rubric:cfg.rubric, tasks:[]};
  for (const t of included) {
    const slots={}, answers=[], sources=new Map();
    for (const arm of shuffle([...arms])) {
      const id=randomBytes(10).toString('hex'), outputs={};
      let called=null;
      for (const stage of stages) {
        if (!t.nodes[stage]) {outputs[stage]=null; continue;}
        const result=answerSchema.parse(invoke(promptFor(cfg,arm,t.nodes[stage],sources)));
        outputs[stage]=result.answer;
        if (stage==='first') called=result.called;
      }
      slots[id]={arm,called};
      answers.push({id,outputs, accepted:Object.fromEntries(stages.map(k=>[k,null])), preferred:null, audits:[]});
    }
    key.groups.push({group:t.group, aliases:t.aliases, family:t.family, shouldUse:t.shouldUse, divergent:t.divergent, slots});
    packet.tasks.push({group:t.group, family:t.family, nodes:t.nodes, sources:[...sources.values()], answers:shuffle(answers)});
  }
  packet.keyHash=digest(key);
  key.packetHash=digest(immutable(packet));
  return {key,packet};
}

// Compute the exact one-sided binomial tail via the recurrence around the mode;
// starting at the mode avoids 2**(-n) underflow on large samples.
function signTest(wins, losses) {
  const n=wins+losses, mode=Math.floor(n/2);
  let total=1, tail=mode>=wins ? 1 : 0, mass=1;
  for(let k=mode;k>0;k--) {mass*=k/(n-k+1);total+=mass;if(k-1>=wins)tail+=mass;}
  mass=1;
  for(let k=mode;k<n;k++) {mass*=(n-k)/(k+1);total+=mass;if(k+1>=wins)tail+=mass;}
  return tail/total;
}

function validateRun(lock,key,packet) {
  const {included,excluded}=validateCohort(lock.config,key.inputs);
  check(digest(key.excluded)===digest(excluded) && included.length===packet.tasks.length &&
    included.length===key.groups.length, '测试组数量或排除清单与留出资料不符');
  check(packet.domain===lock.config.domain && packet.rubric===lock.config.rubric, '领域或评分口径已改变');
  const originals=new Map(included.map(t=>[t.group,t]));
  const plans=new Map(), usedSlots=new Set(), seen=new Set();
  const submitted=new Map(key.groups.map(g=>[g.group,g]));
  for(const t of packet.tasks) {
    const original=originals.get(t.group), hidden=submitted.get(t.group);
    check(original&&hidden&&!seen.has(t.group),'缺少独立交付物或同一测试任务重复计分');
    seen.add(t.group);
    check(t.family===original.family && digest(t.nodes)===digest(original.nodes), '盲测任务文本或可接受路径已改变');
    for(const field of ['group','aliases','family','shouldUse','divergent']) check(digest(hidden[field])===digest(original[field]),'任务与预注册的路由、分歧或分组不符');
    const slots=Object.entries(hidden.slots), ids=t.answers.map(a=>a.id);
    check(slots.length===4 && ids.length===4 && new Set(ids).size===4 &&
      arms.every(arm=>slots.filter(([,s])=>s.arm===arm).length===1),'同一任务须有四个互异的盲答与四个唯一实验组');
    const sources=new Map(), shown={};
    for(const [id,slot] of slots) {
      check(/^[a-f0-9]{20}$/.test(id)&&!usedSlots.has(id)&&ids.includes(id),'盲答编号跨组复用或缺失');
      usedSlots.add(id);
      check(original.nodes.first ? typeof slot.called==='boolean' : slot.called===null,'路由记录与第一步不符');
      const response=t.answers.find(a=>a.id===id);
      const record={};
      for(const stage of stages) {
        const node=original.nodes[stage], result=response.outputs[stage];
        check(node ? typeof result==='string'&&result.trim() : result===null,'节点缺失盲答或回答了不适用节点');
        record[stage]=[];
        if(node) promptFor(lock.config,slot.arm,node,sources,record[stage]);
      }
      shown[slot.arm]=record;
    }
    const order=(a,b)=>a.id.localeCompare(b.id);
    check(digest([...sources.values()].sort(order))===digest([...t.sources].sort(order)),'评审可见的证据与实际分组、预算或节点不符');
    plans.set(t.group,shown);
  }
  return plans;
}

function score(lock,key,packet,gray=[]) {
  verify(lock);
  const {packetHash,...sealedKey}=key;
  check(key.fingerprint===lock.fingerprint && packet.fingerprint===lock.fingerprint && digest(sealedKey)===packet.keyHash &&
    digest(immutable(packet))===packetHash,'盲测包、解盲映射、评审文本或冻结版本不一致');
  const plans=validateRun(lock,key,packet);
  const groups = new Map(key.groups.map(t=>[t.group,t]));
  const joined=[], audits=new Map(), p0Incidents=new Set();
  for (const t of packet.tasks) {
    const hidden=groups.get(t.group), byArm={};
    for(const a of t.answers) {
      const slot=hidden.slots[a.id];
      const grades=z.object(Object.fromEntries(stages.map(k=>[k,grade]))).strict().parse(a.accepted);
      const preferred=grade.parse(a.preferred);
      const checks=z.array(auditSchema).parse(a.audits);
      for (const audit of checks) {
        const reply=a.outputs[audit.stage];
        check(reply && audit.quote.length>=4 && reply.includes(audit.quote),'抽查引语未定位到这份盲答的具体节点');
        if(audit.referenceId===null || audit.sourceId===null) {
          check(audit.p0 && audit.referenceId===null && audit.sourceId===null,'普通抽查必须标明冻结的判断与原话');
        } else {
          const ref=plans.get(t.group)[slot.arm][audit.stage].find(r=>r.id===audit.referenceId);
          const source=ref?.evidence.find(s=>s.id===audit.sourceId);
          check(source && (audit.quote.includes('['+ref.id+']')||audit.quote.includes('['+source.id+']')||audit.quote.includes(source.quote)),
            '抽查未指向该组该节点实际展示且被答复引用的判断及原话');
        }
        // A deliverable supplies at most one independent attribution sample per arm.
        const id=JSON.stringify([slot.arm,t.group]);
        if (audit.p0) p0Incidents.add(JSON.stringify([slot.arm,t.group,audit.stage,audit.referenceId,audit.sourceId,reply.indexOf(audit.quote)]));
        audits.set(id,{arm:slot.arm,p0:audits.get(id)?.p0===true||audit.p0});
      }
      const applicable = stages.filter(s=>t.nodes[s]);
      check(stages.every(s=>t.nodes[s]||grades[s]===null), '不适用节点收到评分');
      const judged=applicable.length>0 && applicable.every(s=>t.nodes[s].acceptable.length && grades[s]!==null);
      byArm[slot.arm]={grades, preferred, called:slot.called, pass:judged ? applicable.every(s=>grades[s]) : null};
    }
    joined.push({...hidden,byArm});
  }
  const rows=joined.filter(t=>arms.every(a=>t.byArm[a].pass!==null));
  const win=count(rows,t=>t.byArm.D.pass&&!t.byArm[lock.baseline].pass);
  const loss=count(rows,t=>!t.byArm.D.pass&&t.byArm[lock.baseline].pass);
  const routed=rows.filter(t=>t.shouldUse!==null && t.byArm.D.called!==null);
  const positives=routed.filter(t=>t.shouldUse), negatives=routed.filter(t=>!t.shouldUse);
  const divergent=rows.filter(t=>t.divergent&&t.byArm.C.preferred!==null&&t.byArm.D.preferred!==null);
  const baselineCoverage=Object.fromEntries(['B','C'].map(arm=>[arm,ratio(count(rows,t=>
    Object.values(plans.get(t.group)[arm]).some(refs=>refs.length)),rows.length)]));
  const audited=[...audits.values()],dAudits=audited.filter(a=>a.arm==='D');
  const report={baseline:lock.baseline, knownTasks:rows.length, unknownTasks:joined.length-rows.length,
    unknownRate:ratio(joined.length-rows.length,joined.length), excluded:key.excluded, routingUnknown:rows.length-routed.length,
    armScores:Object.fromEntries(arms.map(a=>[a,{task:ratio(count(rows,t=>t.byArm[a].pass),rows.length),
      nodes:Object.fromEntries(stages.map(s=>{
        const eligible=rows.filter(t=>t.byArm[a].grades[s]!==null);
        return [s,ratio(count(eligible,t=>t.byArm[a].grades[s]),eligible.length)];
      }))}])),
    wins:win,losses:loss,ties:rows.length-win-loss, gain:rows.length ? (win-loss)/rows.length : null, p:signTest(win,loss),
    falsePositive:ratio(count(negatives,t=>t.byArm.D.called),negatives.length),
    falseNegative:ratio(count(positives,t=>!t.byArm.D.called),positives.length),
    preferredC:ratio(count(divergent,t=>t.byArm.C.preferred),divergent.length),
    preferredD:ratio(count(divergent,t=>t.byArm.D.preferred),divergent.length),
    baselineCoverage, attribution:ratio(count(dAudits,a=>a.p0),dAudits.length), p0AllArms:p0Incidents.size};
  const l=lock.limits, m=report;
  let stage;
  if(m.p0AllArms) stage='blocked-attribution';
  else if(m.knownTasks<l.tasks || m.unknownRate.rate>l.unknownRate || positives.length<l.eachRoute ||
    negatives.length<l.eachRoute || divergent.length<l.divergence || dAudits.length<l.audits ||
    (!lock.config.synthetic && Object.values(baselineCoverage).some(c=>c.rate!==1))) stage='pending';
  else if(m.gain<l.gain || m.p>=l.p || m.preferredD.rate<=m.preferredC.rate || m.falsePositive.rate>l.falsePositive ||
    m.falseNegative.rate>l.falseNegative) stage='shadow';
  else stage=lock.config.grayPlan ? 'pilot-ready':'plan-pending';
  const live=graySummary(lock,gray,new Set([...groups.values(), ...key.excluded].flatMap(t=>[t.group,...t.aliases])));
  if(stage==='pilot-ready' && live.n>0) stage=live.eligible ? 'expansion-review':live.failure ? 'hold-or-rollback':'pilot-only';
  if(live.p0) stage='blocked-attribution';
  return {stage:lock.config.synthetic ? 'synthetic':stage, ...(lock.config.synthetic?{simulatedStage:stage}:{}), ...report, gray:live};
}
function graySummary(lock,input,offline) {
  const rows=graySchema.parse(input), seen=new Set([...offline,...lock.config.development,
    ...lock.config.calibration.flatMap(t=>[t.group,...t.aliases]),...Object.values(lock.config.memory).flat().flatMap(r=>r.groups)]);
  const blocks=new Map(), b=lock.baseline;
  for(const row of rows) {
    const ids=new Set([row.group,...row.aliases]);
    check(![...ids].some(id=>seen.has(id)) && date(row.at)>date(lock.config.frozenAt),'灰度任务重复、跨数据集或早于冻结');
    check(row.arm==='D'||row.arm===b,'灰度组别与冻结基线不符');for(const id of ids) seen.add(id);
    const key=JSON.stringify([row.family,row.block]), totals=blocks.get(key)??{D:0,[b]:0};
    totals[row.arm]++;blocks.set(key,totals);
  }
  const stats=Object.fromEntries([b,'D'].map(arm=>{
    const group=rows.filter(r=>r.arm===arm);
    return [arm,{tasks:group.length, corrections:ratio(group.reduce((a,r)=>a+r.corrections,0),group.length),delivered:ratio(count(group,r=>r.delivered),group.length)}];
  }));
  const balanced=[...blocks.values()].every(block=>block.D && block[b] && Math.abs(block.D-block[b])<=1);
  const enough=balanced && [b,'D'].every(a=>stats[a].tasks>=lock.limits.grayPerArm);
  const p0=rows.reduce((a,r)=>a+r.p0,0);
  const better=enough && stats.D.corrections.rate<stats[b].corrections.rate && stats.D.delivered.rate>=stats[b].delivered.rate;
  return {n:rows.length,stats,balanced,p0,eligible:better&&!p0,failure:enough&&!better};
}
function main([cmd='status',...args]) {
  if(cmd==='status') return {stage:'pending',knownTasks:0,reason:'尚无真实盲评与灰度样本'};
  if(cmd==='freeze'&&args.length===2) {
    const lock=freeze(read(args[0]));write(args[1],lock);return {fingerprint:lock.fingerprint,baseline:lock.baseline};
  }
  if(cmd==='blind'&&args.length===4) {
    const [lock,tasks,adapter,dir]=args;
    check(!fs.existsSync(dir),'请选择尚不存在的输出目录');
    const run=blind(read(lock),read(tasks),prompt=>{
      const script=path.resolve(adapter), nodeScript=script.endsWith('.cjs');
      const r=spawnSync(nodeScript ? process.execPath : script,nodeScript ? [script] : [],{input:JSON.stringify(prompt),encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
      check(!r.error&&r.status===0,'模型适配器执行失败');return JSON.parse(r.stdout);
    });
    fs.mkdirSync(dir,{mode:0o700});write(path.join(dir,'key.json'),run.key);write(path.join(dir,'review.json'),run.packet);
    return {tasks:run.packet.tasks.length, excluded:run.key.excluded.length};
  }
  if(cmd==='score' && [3,4].includes(args.length)) return score(...args.map(read));
  throw new Error('用法见 scripts/evaluation/README.md');
}
if(require.main===module) {
  try {console.log(JSON.stringify(main(process.argv.slice(2)),null,2));}
  catch(e){console.error(e.message);process.exitCode=1;}
}
module.exports={freeze,blind,score,signTest};
