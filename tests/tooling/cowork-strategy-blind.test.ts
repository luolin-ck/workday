import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
const {makePlan,selectTickets,scoreTickets}=require('../../scripts/evaluation/cowork-strategy-blind.cjs');
const models=['strong-fixture','weak-fixture'],arms=['baseline','compact','discovery','feedback','memory','combined'];
function synthetic(){
 const plan=makePlan(models,arms),tickets:any[]=[],rows:any[]=[];
 for(const [i,job] of plan.jobs.entries()){
  if(i===0)continue;
  const reviewId=randomUUID(),ticket={reviewId,prompt:plan.references[job.id].prompt,rubric:plan.references[job.id].quality,reply:'合成内容',artifacts:[{name:'test.md',text:'合成正文'}]};
  rows.push({type:'result',...job,passed:false,reviewId});tickets.push(ticket);
 }
 return {plan,tickets,rows};
}
it('freezes four matched blocks across every model and arm before looking at any score',()=>{
 const {plan}=synthetic();
 expect(plan.jobs).toHaveLength(48);
 expect(plan.blocks.map((b:any)=>[b.id,b.trial])).toEqual([['project-01',0],['artifact-03',1],['discovery-01',2],['long-01',0]]);
 for(const model of models)for(const arm of arms)expect(plan.jobs.filter((j:any)=>j.model===model&&j.arm===arm)).toHaveLength(4);
});
it('preserves actual replies and deliverables, blinds identities, refuses duplicate attempts and keeps missing slots',()=>{
 const {plan,tickets,rows}=synthetic();
 const {review,key}=selectTickets(plan,rows,tickets);
 expect(review.tickets).toHaveLength(47);expect(key.slots).toHaveLength(48);expect(key.slots[0].status).toBe('missing-result');
 expect(JSON.stringify(review)).not.toMatch(/strong-fixture|weak-fixture|baseline|combined|reviewId|strategyExercised|referenceMetrics/);
 expect(review.tickets[0].artifacts[0].text).toBe('合成正文');
 expect(selectTickets(plan,[...rows].reverse(),[...tickets].reverse()).review).toEqual(review);
 expect(()=>selectTickets(plan,[...rows,rows[0]],tickets)).toThrow(/duplicate/i);
 const wrong=structuredClone(tickets);wrong[0].prompt='unrelated';expect(()=>selectTickets(plan,rows,wrong)).toThrow(/prompt/i);
});
it('rejects incomplete judgments and reports inaccessible evidence separately from a failed answer',()=>{
 const {plan,tickets,rows}=synthetic(),{review,key}=selectTickets(plan,rows,tickets);
 const decisions=review.tickets.map((t:any,i:number)=>({ticketId:t.ticketId,verdict:i===0?'fail':'pass',reason:'合成理由。'}));
 expect(()=>scoreTickets(key,decisions.slice(1))).toThrow(/missing/i);
 const output=scoreTickets(key,decisions);expect(output.totals).toEqual({planned:48,reviewed:47,pass:46,fail:1,unscorable:0,unavailable:1});
});
it('emits complete six-arm blind batches early without replacing missing slots or duplicating tickets',()=>{
 const {readyBatches,checkBallot}=require('../../scripts/evaluation/cowork-strategy-blind.cjs');
 const {plan,tickets,rows}=synthetic(),group=plan.blocks[0].id;
 const partial=selectTickets(plan,rows.filter((r:any)=>r.id===group),tickets);
 const batches=readyBatches(plan,partial,'synthetic-only-salt',false);
 expect(batches).toHaveLength(1);expect(batches[0].review.tickets).toHaveLength(6);
 expect(JSON.stringify(batches[0].review)).not.toContain('weak-fixture');
 expect(readyBatches(plan,partial,'synthetic-only-salt',false)).toEqual(batches);
 const final=readyBatches(plan,partial,'synthetic-only-salt',true);expect(final).toHaveLength(8);
 const ids=final.flatMap((g:any)=>g.review.tickets.map((t:any)=>t.ticketId));expect(new Set(ids).size).toBe(ids.length);
 const ballot=batches[0].review.tickets.map((t:any)=>({ticketId:t.ticketId,verdict:'pass',reason:'经查符合要求'}));
 expect(()=>checkBallot(batches[0].review,ballot)).not.toThrow();
 expect(()=>checkBallot(batches[0].review,[...ballot,ballot[0]])).toThrow();
});
