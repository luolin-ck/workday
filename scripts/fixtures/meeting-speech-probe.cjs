// Explicit, offline engine check. Input is the upstream bilingual sample, never a microphone.
const fs=require('node:fs');
const {Readable,PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const assert=require('node:assert/strict');
const path=require('node:path');
const {launcher,startCapture,probeModels}=require('../../dist/main/meetings/capture');
const {probeReview}=require('../../dist/main/meetings/speaker-review');
const {MeetingModels,modelFiles}=require('../../dist/main/meetings/pack');
const root=path.resolve(__dirname,'../../test-data/meeting-asr-fixture');
const native=path.resolve(__dirname,'../../native');
async function main(){
  const dir=await fs.promises.mkdtemp(path.join(root,'install-'));
  try{
    const models=new MeetingModels(dir,async url=>{
      const file=modelFiles.find(f=>f.url===url);
      assert.ok(file);
      return new Response(Readable.toWeb(fs.createReadStream(path.join(root,file.name))));
    },async(stage,signal)=>{
      await probeModels(launcher(native,stage),signal);
      await probeReview(native,stage,signal);
    });
    await models.init();
    assert.equal(models.state.status,'absent');
    await models.install();
    assert.equal(models.state.status,'installed',models.state.error);
    await recognize(models);
    await models.remove();
    assert.equal(models.state.status,'absent');
    console.log('PASS offline install, validation, bilingual ASR, diarization, removal');
  }finally{await fs.promises.rm(dir,{recursive:true,force:true})}
}
async function recognize(models){
  const launch=launcher(native,models.root);
  const sample=fs.readFileSync(path.join(root,'test_wavs/1.wav')).subarray(44);
  const source=Buffer.concat([sample,Buffer.alloc(64000),sample]);
  const synthetic=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  synthetic.stdin.resume();
  synthetic.stdin.on('end',()=>synthetic.emit('close',0));
  const turns=[];
  let interim=0,device='';
  await new Promise((resolve,reject)=>{
    const capture=startCapture({
      verify:signal=>models.verify(signal),permission:async()=>true,
      launch:kind=>{
        if(kind!=='input')return launch(kind);
        setImmediate(async()=>{
          synthetic.stderr.write('{"type":"ready","device":"fixture"}\n');
          for await(const bytes of Readable.from([source])) {
            for(let i=0;i<bytes.length;i+=3200){
              synthetic.stdout.write(bytes.subarray(i,i+3200));
              await new Promise(r=>setTimeout(r,20));
            }
          }
          capture.stop(true).then(resolve,reject);
        });
        return synthetic;
      }
    },{
      ready:value=>{device=value},partial:text=>{if(text)interim++},level:()=>{},
      speech:turn=>turns.push(turn),error:msg=>reject(new Error(msg))
    });
  });
  assert.equal(device,'fixture');
  assert.ok(interim>0);
  assert.equal(turns.map(t=>t.text).join('').match(/第一种/g)?.length,2);
  assert.ok(turns.some(t=>t.startMs>7000));
  assert.ok(turns.some(t=>t.speaker==='发言人 1'));
  assert.ok(turns.every(t=>t.startMs>=0&&t.startMs<=t.endMs&&t.endMs<=source.length/32));
  console.log({elapsedAudioMs:source.length/32,interim,turns:turns.length,labels:[...new Set(turns.map(t=>t.speaker))]});
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
