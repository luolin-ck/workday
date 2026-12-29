// Isolated CPU worker. Only signed 16-bit mono PCM arrives on stdin.
import path from 'node:path';
import type { Utterance } from './align';
import {SentencePass} from './second-pass';

const file=(name:string)=>path.join(process.argv[2],name);
const {OnlineRecognizer,OfflineRecognizer}=require('sherpa-onnx-node');
const recognizer=new OnlineRecognizer({
  featConfig:{sampleRate:16000,featureDim:80},
  modelConfig:{
    transducer:{encoder:file('encoder-epoch-99-avg-1.int8.onnx'),decoder:file('decoder-epoch-99-avg-1.onnx'),joiner:file('joiner-epoch-99-avg-1.int8.onnx')},
    tokens:file('tokens.txt'),numThreads:2,debug:0,provider:'cpu'
  },
  enableEndpoint:1,rule1MinTrailingSilence:2.4,rule2MinTrailingSilence:1.2,rule3MinUtteranceLength:12,
  decodingMethod:'modified_beam_search',maxActivePaths:4
});
const accurate=new OfflineRecognizer({
  featConfig:{sampleRate:16000,featureDim:80},
  modelConfig:{
    funasrNano:{
      encoderAdaptor:file('encoder_adaptor.int8.onnx'),llm:file('llm.int8.onnx'),
      embedding:file('embedding.int8.onnx'),tokenizer:file('Qwen3-0.6B'),
      hotwords:'WorkDay,Codex,GitHub,Agent Trace,ChatGPT,MCP,API,智能体,联调,工作流,端侧推理,向量数据库,知识库,检索增强生成,大模型,上下文',
      maxNewTokens:128,temperature:0.000001,topP:0.8,seed:42,itn:1
    },
    numThreads:4,debug:0,provider:'cpu'
  },
  decodingMethod:'greedy_search'
});
const pass=new SentencePass(async samples=>{
  const sentence=accurate.createStream();
  sentence.acceptWaveform({samples,sampleRate:16000});
  return (await accurate.decodeAsync(sentence)).text;
},event=>process.stdout.write(JSON.stringify(event)+'\n'));
const stream=recognizer.createStream();
let samplesSeen=0,spare=Buffer.alloc(0);
function report(final:boolean){
  const result:Utterance=recognizer.getResult(stream);
  pass.report(result,final,Math.floor(samplesSeen/16));
}
function decode(){
  while(recognizer.isReady(stream)){
    recognizer.decode(stream);
    const endpoint=recognizer.isEndpoint(stream);
    report(endpoint);
    if(endpoint)recognizer.reset(stream);
  }
}
async function consume(){
  for await(const data of process.stdin){
    const bytes=spare.length?Buffer.concat([spare,data]):data;
    if(bytes!==data){spare.fill(0);data.fill(0)}
    const size=bytes.length-(bytes.length%2);
    spare=Buffer.from(bytes.subarray(size));
    try{
      for(let i=0;i<size;i+=3200){
        await pass.waitForCapacity();
        const samples=new Float32Array(Math.min(3200,size-i)/2);
        for(let j=0;j<samples.length;j++)samples[j]=bytes.readInt16LE(i+j*2)/32768;
        bytes.fill(0,i,i+samples.length*2);
        samplesSeen+=samples.length;
        pass.append(samples);
        try{stream.acceptWaveform({samples,sampleRate:16000})}
        finally{samples.fill(0)}
        decode();
      }
    }finally{bytes.fill(0)}
  }
  spare.fill(0);
  await pass.waitForCapacity();
  stream.acceptWaveform({samples:new Float32Array(12800),sampleRate:16000});
  stream.inputFinished();
  decode();
  report(true);
}
process.stdout.write('ready\n');
void consume();
