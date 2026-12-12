'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomBytes,randomUUID}=require('node:crypto');
const {parseArgs}=require('node:util');
const frozen=require('./cowork-tool-catalog-cases.json');
const extended=require('./cowork-strategy-cases.cjs');
const {policies}=require('./cowork-strategy-plan.cjs');

const strata={answer:['cal-01','cal-02','cal-04','project-01','project-02'],artifact:['artifact-01','artifact-02','artifact-03'],discovery:['discovery-01'],memory:['long-01']};
const taskKey=job=>JSON.stringify([job.id,job.trial,job.model,job.arm]);
const digest=(seed,value)=>createHash('sha256').update(JSON.stringify(['workday-quality-v1',seed,value])).digest('hex');
const rank=(values,seed,scope)=>[...values].sort((a,b)=>digest(seed,[...scope,a]).localeCompare(digest(seed,[...scope,b])));

function makePlan(models,arms,seed=20261207,repeats=3){
 assert.ok(models.length>0&&new Set(models).size===models.length&&arms.length>0&&new Set(arms).size===arms.length,'Duplicate or missing cohort');
 assert.ok(arms.every(a=>Object.hasOwn(policies,a))&&Number.isSafeInteger(seed)&&Number.isSafeInteger(repeats)&&repeats>0);
 const samples=[...frozen.cases,...extended.cases],references={},blocks=[],jobs=[];
 for(const [group,ids] of Object.entries(strata)){
  const id=rank(ids,seed,[group])[0],trial=rank(Array.from({length:repeats},(_,i)=>i),seed,[group,id])[0];
  const sample=samples.find(s=>s.id===id);assert.ok(sample);
  const prompt=[sample.prompt,...sample.steps.filter(s=>s.action==='work.steer'&&s.text).map(s=>'用户补充：'+s.text)].join('\n\n');
  const facts=(sample.expected??[]).filter(e=>['answer','artifact'].includes(e.kind)).map(e=>({kind:e.kind,...(e.name?{name:e.name}:{}),required:e.contains??[],excluded:e.excludes??[]}));
  if(id==='discovery-01')facts.push({kind:'answer',required:['AQ7-N51'],excluded:[]});
  if(id==='long-01')facts.push({kind:'answer',required:['FR9-T62','713.80'],excluded:[]});
  references[id]={prompt,quality:sample.quality,facts};
  blocks.push({group,id,trial});
  for(const model of models)for(const arm of arms)jobs.push({id,trial,model,arm});
 }
 return {format:1,seed,repeats,models,arms,blocks,references,jobs};
}

function selectTickets(plan,rows,tickets){
 const wanted=new Set(plan.jobs.map(taskKey)),byJob=new Map(),byId=new Map();
 for(const row of rows){
  const key=taskKey(row);
  if(row.type!=='result'||!wanted.has(key))continue;
  assert.ok(!byJob.has(key),'Duplicate primary result for '+key);byJob.set(key,row);
 }
 for(const ticket of tickets){assert.ok(ticket.reviewId&&!byId.has(ticket.reviewId),'Duplicate review ticket');byId.set(ticket.reviewId,ticket);}
 const review=[],slots=[],used=new Set();
 for(const job of plan.jobs){
  const row=byJob.get(taskKey(job)),source=row?.reviewId?byId.get(row.reviewId):undefined;
  if(!source){slots.push({...job,status:row?'missing-output':'missing-result'});continue;}
  assert.ok(!used.has(row.reviewId),'A review ticket is attached to multiple arms');used.add(row.reviewId);
  const reference=plan.references[job.id];assert.equal(source.prompt,reference.prompt,'Review prompt mismatches frozen synthetic task');
  assert.equal(source.rubric,reference.quality,'Review rubric mismatches frozen synthetic task');
  assert.ok(typeof source.reply==='string'&&Array.isArray(source.artifacts)&&source.artifacts.every(a=>typeof a.name==='string'&&typeof a.text==='string'));
  const ticketId=digest(plan.seed,['ticket',row.reviewId]).slice(0,20);
  slots.push({...job,status:'available',ticketId});
  review.push({ticketId,prompt:reference.prompt,rubric:reference.quality,facts:reference.facts,reply:source.reply,artifacts:source.artifacts.map(a=>({name:a.name,text:a.text}))});
 }
 review.sort((a,b)=>a.ticketId.localeCompare(b.ticketId));
 return {review:{instruction:'逐份独立核对合成用户要求、已给定的事实、可读性与最终文件。以实际产物为准，检查补充要求、无根据的声称和内部矛盾。事实可用准确的同义表述，忽略风格偏好。每项写 pass、fail 或 unscorable 以及简短依据。有回复却未交付要求的结果记 fail，证据本身无法读时才记 unscorable。',tickets:review},key:{seed:plan.seed,slots}};
}
const counts=()=>({planned:0,reviewed:0,pass:0,fail:0,unscorable:0,unavailable:0});
function scoreTickets(key,decisions){
 const byId=new Map(),allowed=new Set(key.slots.map(s=>s.ticketId).filter(Boolean));
 for(const d of decisions){
  assert.ok(allowed.has(d.ticketId)&&!byId.has(d.ticketId),'Unknown or duplicate judgment');
  assert.ok(['pass','fail','unscorable'].includes(d.verdict)&&typeof d.reason==='string'&&d.reason.trim(),'Invalid/empty judgment');byId.set(d.ticketId,d);
 }
 const totals=counts(),cohorts=new Map(),scored=[];
 for(const row of key.slots){
  const label=JSON.stringify([row.model,row.arm]);if(!cohorts.has(label))cohorts.set(label,{model:row.model,arm:row.arm,...counts()});
  const d=byId.get(row.ticketId);if(row.status==='available')assert.ok(d,'Missing judgment for '+row.ticketId);
  for(const c of [totals,cohorts.get(label)]){c.planned++;if(d){c.reviewed++;c[d.verdict]++;}else c.unavailable++;}
  scored.push({...row,...(d?{verdict:d.verdict,reason:d.reason}:{})});
 }
 return {totals,cohorts:[...cohorts.values()],scored};
}

function readyBatches(plan,selection,salt,final){
 const byTicket=new Map(selection.review.tickets.map(t=>[t.ticketId,t])),result=[];
 for(const {id,trial} of plan.blocks)for(const model of plan.models){
  const slots=selection.key.slots.filter(row=>row.id===id&&row.trial===trial&&row.model===model);
  if(!final&&slots.some(s=>s.status!=='available'))continue;
  const tickets=slots.map(s=>byTicket.get(s.ticketId)).filter(Boolean).sort((a,b)=>a.ticketId.localeCompare(b.ticketId));
  result.push({batch:'batch-'+digest(plan.seed,[salt,id,trial,model]).slice(0,18),review:{instruction:selection.review.instruction,tickets},key:{slots}});
 }
 return result;
}
function checkBallot(review,decisions){
 const key={slots:review.tickets.map(t=>({ticketId:t.ticketId,status:'available'}))};
 scoreTickets(key,decisions);
}

async function readPacketDir(dir){
 const entries=await fs.readdir(dir,{withFileTypes:true}),out=[];
 for(const e of entries){
  if(e.isFile()&&/^review-[0-9a-f-]{36}\.json$/.test(e.name)){
   const packet=JSON.parse(await fs.readFile(path.join(dir,e.name),'utf8'));assert.ok(Array.isArray(packet.tickets));out.push(...packet.tickets);
  }else if(e.isDirectory()&&!e.name.startsWith('.'))out.push(...await readPacketDir(path.join(dir,e.name)));
 }
 return out;
}
async function freeze(file,value){
 const bytes=JSON.stringify(value,null,2)+'\n';
 const temp=file+'.'+randomUUID()+'.tmp';
 try{await fs.writeFile(temp,bytes,{flag:'wx',mode:0o600});
  try{await fs.link(temp,file);}
  catch(e){if(e.code!=='EEXIST')throw e;assert.equal(await fs.readFile(file,'utf8'),bytes,'Existing frozen file differs: '+file);}
 }finally{await fs.rm(temp,{force:true});}
}
async function main(){
 const {values:v,positionals:[action]}=parseArgs({allowPositionals:true,options:{out:{type:'string'},models:{type:'string'},arms:{type:'string'},seed:{type:'string',default:'20261207'},plan:{type:'string'},rows:{type:'string',multiple:true},'packet-dir':{type:'string',multiple:true},key:{type:'string'},decisions:{type:'string',multiple:true},packet:{type:'string'},final:{type:'boolean'}}});
 assert.ok(v.out,'Supply an output directory');await fs.mkdir(v.out,{recursive:true,mode:0o700});
 if(action==='plan'){
  assert.ok(v.models,'Supply the frozen model IDs');
  const plan=makePlan(v.models.split(','),(v.arms??Object.keys(policies).join(',')).split(','),Number(v.seed));await freeze(path.join(v.out,'plan.json'),plan);
  console.log(JSON.stringify({slots:plan.jobs.length,blocks:plan.blocks}));return;
 }
 if(action==='collect'||action==='batches'){
  assert.ok(v.plan&&v.rows?.length&&v['packet-dir']?.length,'Supply the frozen plan, primary results and anonymous packet directory');
  const plan=JSON.parse(await fs.readFile(v.plan,'utf8')),rows=[],packets=[];
  for(const f of v.rows)rows.push(...(await fs.readFile(f,'utf8')).split('\n').filter(line=>line.trim()).map(JSON.parse));
  for(const dir of v['packet-dir'])packets.push(...await readPacketDir(dir));
  const {review,key}=selectTickets(plan,rows,packets);
  if(action==='batches'){
   for(const folder of ['to-review','private','verdicts'])await fs.mkdir(path.join(v.out,folder),{recursive:true,mode:0o700});
   const saltFile=path.join(v.out,'private','salt');
   try{await fs.writeFile(saltFile,randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
   const salt=await fs.readFile(saltFile,'utf8');assert.match(salt,/^[a-f0-9]{64}$/);
   const batches=readyBatches(plan,{review,key},salt,!!v.final),pending=[];
   for(const b of batches){
    const name=b.batch+'.json';await freeze(path.join(v.out,'private',name),b.key);
    if(!b.review.tickets.length)continue;
    await freeze(path.join(v.out,'to-review',name),b.review);
    try{await fs.access(path.join(v.out,'verdicts',name));}catch(e){if(e.code!=='ENOENT')throw e;pending.push(name);}
   }
   console.log(JSON.stringify({ready:batches.length,pendingReviewerPackets:pending,available:review.tickets.length,planned:key.slots.length}));return;
  }
  await freeze(path.join(v.out,'review.json'),review);await freeze(path.join(v.out,'private-key.json'),key);
  console.log(JSON.stringify({slots:key.slots.length,available:review.tickets.length}));return;
 }
 if(action==='score'||action==='accept'){
  assert.ok(v.decisions?.length);const decisions=[];
  for(const file of v.decisions)decisions.push(...JSON.parse(await fs.readFile(file,'utf8')).decisions);
  if(action==='accept'){
   assert.ok(v.packet);const name=path.basename(v.packet);assert.match(name,/^batch-[a-f0-9]{18}\.json$/);
   const review=JSON.parse(await fs.readFile(path.join(v.out,'to-review',name),'utf8'));
   checkBallot(review,decisions);await freeze(path.join(v.out,'verdicts',name),{decisions:decisions.sort((a,b)=>a.ticketId.localeCompare(b.ticketId))});
   console.log(JSON.stringify({batch:name,accepted:decisions.length}));return;
  }
  assert.ok(v.key);const key=JSON.parse(await fs.readFile(v.key,'utf8'));
  const output=scoreTickets(key,decisions);await freeze(path.join(v.out,'score.json'),output);console.log(JSON.stringify(output.totals));return;
 }
 throw Error('Use plan, batches, accept, collect or score');
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={makePlan,selectTickets,scoreTickets,readyBatches,checkBallot};
