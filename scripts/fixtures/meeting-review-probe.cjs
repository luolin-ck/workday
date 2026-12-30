// Offline test only. Supply the local model directory and a 16 kHz mono test
// fixture with two alternating speakers (raw s16le). No capture or file output.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const path=require('node:path');
const [root,file]=process.argv.slice(2);
assert(root&&file,'usage: node scripts/fixtures/meeting-review-probe.cjs models two-speakers.pcm');
const audio=fs.readFileSync(file);
function header(n){
 const h=Buffer.alloc(4);h.writeUInt32LE(n);return h;
}
function review(messages){
 const input=Buffer.concat(messages);
 const result=spawnSync(path.resolve('native/meeting-speakers'),[root,'--review'],{input,timeout:90000});
 input.fill(0);
 assert.equal(result.status,0,'review worker must load and close normally '+(result.signal??''));
 const lines=result.stdout.toString().trim().split('\n');
 assert.equal(lines.shift(),'ready');
 const spans=lines.pop();
 assert.deepEqual(lines,messages.filter(b=>b.length===4&&b.readUInt32LE()===0).map(()=>'paused'));
 const timeline=JSON.parse(spans);
 assert(timeline.every(row=>row.length===3&&row.every(Number.isInteger)&&row[0]>=0&&row[1]>row[0]&&row[2]>0&&row[2]<=8));
 return timeline;
}
try{
 const frames=[];
 for(let i=0;i<audio.length;i+=6401){
  const p=audio.subarray(i,i+6401);
  frames.push(header(p.length),p);
 }
 const auto=review([...frames,header(0xffffffff)]);
 const two=review([...frames,header(0),...frames,header(0xffffffff-2)]);
 const voices=spans=>new Set(spans.map(s=>s[2])).size;
 const ms=audio.length/32;
 console.log({ms,auto:voices(auto),withTarget:voices(two)});
 assert.equal(voices(auto),2);assert.equal(voices(two),2);
 assert(auto.every(s=>s[1]<=Math.ceil(ms)));
 assert.equal(voices(two.filter(s=>s[0]>=ms+10000)),2);
 assert.equal(voices(two.filter(s=>s[1]<=ms)),2);
 assert(two.every(s=>s[1]<=ms||s[0]>=ms+10000));
 const silence=Buffer.alloc(32000);
 assert.deepEqual(review([header(silence.length),silence,header(0xffffffff)]),[]);
}finally{audio.fill(0)}
