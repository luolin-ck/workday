// No microphone or file input. Simulate the app disappearing with a pipe
// still open. Only a worker that watches its parent will exit before EOF.
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const path=require('node:path');
async function main(){
  const models=process.argv[2];
  assert(models,'usage: node scripts/fixtures/meeting-review-exit.cjs models');
  const parent=spawn(process.execPath,['-e',`
    const {spawn}=require('node:child_process');
    spawn(process.argv[1],[process.argv[2],'--review'],{stdio:[3,4,'ignore']}).unref();
    process.once('message',()=>process.exit(0));
  `,path.resolve('native/meeting-speakers'),models],{stdio:['ignore','ignore','ignore','pipe','pipe','ipc']});
  const [input,output]=parent.stdio.slice(3);
  const closed=once(output,'end');
  const timeout=setTimeout(()=>input.end(),60000);
  let timer;
  try{
    const [ready]=await once(output,'data');
    assert.equal(String(ready),'ready\n');
    input.write(Buffer.alloc(4));
    const [paused]=await once(output,'data');
    assert.equal(String(paused),'paused\n');
    parent.send('exit');
    const result=await Promise.race([closed.then(()=>true),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(false),4000)})]);
    assert(result,'orphaned reviewer kept the audio pipe open');
    console.log('PASS reviewer released its session without waiting for EOF');
  }finally{
    clearTimeout(timer);clearTimeout(timeout);
    input.end();
    if(parent.connected)parent.disconnect();
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1});
