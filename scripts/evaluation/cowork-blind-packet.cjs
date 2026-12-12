'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createHash,randomUUID} = require('node:crypto');

async function openBlindPacket(directory) {
  await fs.mkdir(directory,{recursive:true, mode:0o700});
  const file = path.join(directory, 'review-'+randomUUID()+'.json');
  let tickets = [];
  return {async add(sample,ctx,request,reply){
    const reviewId = randomUUID();
    const work = request.workId ? ctx.store.get('workSessions',request.workId) : null;
    const artifacts = [];
    if (work?.status === 'completed') {
      for (const ref of work.runtime.graph?.candidate?.artifacts ?? []) {
        const metadata = work.artifacts.find(a=>a.id === ref.id);
        assert.ok(metadata && metadata.sha256 === ref.sha256, 'Final artifact reference does not match its work record');
        const {text} = await ctx.service.call('work.artifact.read',{workId:work.id,artifactId:ref.id});
        assert.equal(createHash('sha256').update(text).digest('hex'),ref.sha256,'Verified artifact bytes do not match');
        artifacts.push({name:metadata.name,text});
      }
    }
    const supplements = sample.steps.filter(s=>s.action === 'work.steer' && s.text).map(s=>'用户补充：'+s.text);
    const prompt = [sample.prompt,...supplements].join('\n\n');
    const ticket = {reviewId,prompt,rubric:sample.quality,reply:reply.content,artifacts};
    // Keep one atomic packet. Random ID order hides the original arm dispatch order.
    const next = [...tickets,ticket].sort((a,b)=>a.reviewId.localeCompare(b.reviewId));
    const temp = file+'.'+randomUUID()+'.tmp';
    try {
      await fs.writeFile(temp,JSON.stringify({tickets:next},null,2)+'\n',{flag:'wx',mode:0o600});
      await fs.rename(temp,file);
    } finally {await fs.rm(temp,{force:true});}
    tickets = next;
    return reviewId;
  }};
}

module.exports = {openBlindPacket};
