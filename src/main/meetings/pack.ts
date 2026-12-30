import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type {MeetingPack} from '../../shared/meeting-records';
import {AppError,requireThat} from '../validation';

export type ModelFile = {name:string; url:string; size:number; sha:string};
const asr='https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/resolve/98590b7ed6443e77b714204da2757d75e1a642f4/';
const nano='https://huggingface.co/csukuangfj/sherpa-onnx-funasr-nano-int8-2025-12-30/resolve/6f16bd378457e13f36ccf3910df9017f96c346fb/';
const speakers='https://huggingface.co/FluidInference/nemotron-3-diarization-coreml/resolve/25a90f97f254428d4b30374b76af9c74fdee8327/';
const community='https://huggingface.co/FluidInference/speaker-diarization-coreml/resolve/7eab74f3463c736418d0eb10296261ae581146c9/';
function filesAt(url:string,files:Omit<ModelFile,'url'>[]):ModelFile[]{
  return files.map(f=>({...f,url:url+f.name}));
}
export const modelFiles:ModelFile[]=[
  ...filesAt(asr,[
    {name:'decoder-epoch-99-avg-1.onnx',size:13876452,sha:'2e3b5ec371f8899ee6acd829fd753ba45772df57a91bdf37cde3136354e7db7d'},
    {name:'encoder-epoch-99-avg-1.int8.onnx',size:181895032,sha:'8fa764187a261844f859d7143ebaa563af5d10adfece4c18a8f414c88cba2a9b'},
    {name:'joiner-epoch-99-avg-1.int8.onnx',size:3228404,sha:'1ed689c5ed19dbaa725d9d191bb4822b5f4855a39e1ffd28cbc1f340d25b2ee0'},
    {name:'tokens.txt',size:56317,sha:'a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3'}
  ]),
  ...filesAt(nano,[
    {name:'Qwen3-0.6B/merges.txt',size:1671853,sha:'8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5'},
    {name:'Qwen3-0.6B/tokenizer.json',size:11422654,sha:'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4'},
    {name:'Qwen3-0.6B/vocab.json',size:2776833,sha:'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910'},
    {name:'embedding.int8.onnx',size:155584380,sha:'95e61cd0c9c3b9543339a4cf973c95c116815e745ccc1e0285cbd81f76d18644'},
    {name:'encoder_adaptor.int8.onnx',size:237792748,sha:'f36dea2e30fbc33b5db1d7a7265cc976c5e5586c77b042d5adb1ad27c72db422'},
    {name:'llm.int8.onnx',size:600356593,sha:'dfbf9aa3be41bccc257587f151e15c63fbe1b549f2b517f5ccd5bdce3bf4322a'}
  ]),
  ...filesAt(speakers,[
    {name:'learnable_sil_emb.bin',size:2048,sha:'d4417b3c0eabdf7c47032fac2b5b5a7ee83d819a6ddda8fd8eaf74e2b5cc4ac7'}
  ]),
  ...filesAt(speakers+'monolithic/v2/',[
    {name:'Nemotron3Diarizer_fast32.mlmodelc/analytics/coremldata.bin',size:243,sha:'7932ba85d07f09ba8feff996e1278f376a9139e31141d2827021f1c225e590ae'},
    {name:'Nemotron3Diarizer_fast32.mlmodelc/coremldata.bin',size:755,sha:'fbc2d4dc25147427269e4774a5b8e3dd6b613e8c8458d74c7462a1a377dbae75'},
    {name:'Nemotron3Diarizer_fast32.mlmodelc/model.mil',size:501830,sha:'e2f0cbbf88e824385475779b637c36281c5f98f339783840bdf7b3dfcd08c123'},
    {name:'Nemotron3Diarizer_fast32.mlmodelc/weights/weight.bin',size:198566016,sha:'7353d8e7a5d29a8d15edf86dbf40bed4e82b7b8f456f302d5cdcbf850ed25358'}
  ]),
  // Community-1 offline speaker correction. Keep the upstream attribution and citations with the models.
  ...filesAt(community,[
    {name:'Embedding.mlmodelc/analytics/coremldata.bin',size:243,sha:'8d6706436639b53830b4dbe8aaf9c9a843f7f582d63e16f3cb8bb7c6ccd58682'},
    {name:'Embedding.mlmodelc/coremldata.bin',size:704,sha:'4a705bac27d151d9642f37609296042a15602a42253039e0921dc9e75da7e004'},
    {name:'Embedding.mlmodelc/metadata.json',size:2818,sha:'1854371eb6b438fb8aeac96afb45c999af7902581c06afdfcd7ff3cb1ce66be5'},
    {name:'Embedding.mlmodelc/model.mil',size:78432,sha:'22fa958aef72a561c21f874a07cbdcd30fdf40ee961c0bc2fb67c119273b46d3'},
    {name:'Embedding.mlmodelc/weights/weight.bin',size:13412288,sha:'99356b2985b8d43880a657024d941d450b38820451ccff903f76ed4e52d1868b'},
    {name:'FBank.mlmodelc/analytics/coremldata.bin',size:243,sha:'0e8bd3a8b82ac123580989f490e4d9245127c535857630b543311268accc3f0a'},
    {name:'FBank.mlmodelc/coremldata.bin',size:853,sha:'57ac436bb0671cbb5527a339134d695f752eb77f7a18966b93c6835335595759'},
    {name:'FBank.mlmodelc/metadata.json',size:3409,sha:'2623785f5d186893b82d01e84aa33a7704ef763c3309e02055f22dc9d871ce9a'},
    {name:'FBank.mlmodelc/model.mil',size:15667,sha:'27aaeb21569e81bdbe2eef87789f50a37cfea800039bd134448a9417de2f30ed'},
    {name:'FBank.mlmodelc/weights/weight.bin',size:1776896,sha:'9e83fdd3ea78064b078069e4d9141603c61c47a27fd19e7e3142ff7476f8db36'},
    {name:'PldaRho.mlmodelc/analytics/coremldata.bin',size:243,sha:'8940ea6044dbcbefa22da8cc41e0b485e1fb5ed89aecaf37c6e0c483a97ddcd7'},
    {name:'PldaRho.mlmodelc/coremldata.bin',size:763,sha:'4d9741477f721c79b09fcdfe455110c4b7d4272e2de3496bf1729d966d3ee418'},
    {name:'PldaRho.mlmodelc/metadata.json',size:2749,sha:'b314cf25a93e46b4076883a6f5a2f8848b73c3851bd9d36074d067f35a1c7945'},
    {name:'PldaRho.mlmodelc/model.mil',size:7613,sha:'83aee2e5310d19b5f202aea97d07a0e12102556d1b32ef3ed08b36f7f9725041'},
    {name:'PldaRho.mlmodelc/weights/weight.bin',size:200192,sha:'80f7d229202636d372428c90596f11a91545f07da77259f07153aaf225914a36'},
    {name:'Segmentation.mlmodelc/analytics/coremldata.bin',size:243,sha:'64265f8e7ad41a5f68d630c15288c2499cca5892ad49e20096819cdeac004cdb'},
    {name:'Segmentation.mlmodelc/coremldata.bin',size:812,sha:'ea51481b8bd3e496ad3cf16f066ddaa37f20e8772eaac76b3393c28de20e06bc'},
    {name:'Segmentation.mlmodelc/metadata.json',size:3410,sha:'88dbf0b07208fe142e1729c2b4c974ad3599fcb2ae5d5f18fce782b225384124'},
    {name:'Segmentation.mlmodelc/model.mil',size:43063,sha:'d37e4ce30b406a6b34f765f769b9baed3178cc0c2b2e299c641daa43a052dd3f'},
    {name:'Segmentation.mlmodelc/weights/weight.bin',size:5959360,sha:'c3189a64946c75bc24fcb98afe89ad78c52bdbadfdf65e857fb1b81e2cc9fbb2'},
    {name:'plda-parameters.json',size:89416,sha:'38ee28d4269c076cef254ee760bbd811f0738a92e0f01f9699ad372828c5de8f'},
    {name:'LICENSE',size:19759,sha:'736763bf08829e36266b8a3bebcc041ac68575424e976490671a7e6b43a525cf'},
    {name:'NOTICE.md',size:4247,sha:'d8e53d399c5345cabc4763732ba096e7e18ff42c861d57b73edb73b0c9ce9356'},
    {name:'README.md',size:5058,sha:'6655513e3fa9c13a9c919e268e1bb67757e7093b49bf5642ceb7b5c9ebcba3d1'}
  ])
];

type FetchModel=(url:string,signal:AbortSignal)=>Promise<Response>;
const supported=process.platform==='darwin' && process.arch==='arm64' && parseInt(os.release())>=23;
const fileBytes=(files:ModelFile[])=>files.reduce((sum,f)=>sum+f.size,0);

export class MeetingModels {
  readonly root:string;
  state:MeetingPack;
  changed=()=>{};
  private pending?:AbortController;
  private task?:Promise<void>;
  // Transfers are sequential. Only completed files from this session may be rechecked on retry.
  private stagedCount=0;
  constructor(private directory:string, private fetch:FetchModel, private probe:(root:string,signal:AbortSignal)=>Promise<void>,
      private files=modelFiles, private enabled=supported) {
    this.root=path.join(directory,'models');
    this.state={status:enabled?'absent':'unsupported',bytes:0,total:fileBytes(files),version:'3',
      error:enabled?undefined:'需要配备 Apple 芯片并运行 macOS 14 或更高版本的 Mac。'};
  }
  private update(status:MeetingPack['status'],bytes=0,error?:string){
    this.state={...this.state,status,bytes,error};
    this.changed();
  }
  async init(){
    if(!this.enabled)return;
    // An interrupted upgrade can leave the old folder between the two renames.
    const old=this.root+'.previous';
    if(!await this.exists(this.root) && await this.exists(old))await fs.rename(old,this.root);
    await fs.rm(this.root+'.part',{recursive:true,force:true});
    if(!await this.exists(this.root))return;
    try{
      await this.check(this.root,false);
      this.update('installed',this.state.total);
    }catch{
      if(await this.legacyPack())this.update('outdated');
      else this.update('failed',0,'文件不完整，请重新下载。');
    }
  }
  // V1 and V2 had no version file. V3 still uses fast32, so distinguish a
  // damaged V3 installation from an older pack. Reuse always checks the actual bytes.
  private async legacyPack(){
    for(const name of ['Embedding.mlmodelc','Segmentation.mlmodelc']){
      if(await this.exists(path.join(this.root,name)))return false;
    }
    for(const preset of ['fast','fast32']){
      const weight=path.join(this.root,'Nemotron3Diarizer_'+preset+'.mlmodelc/weights/weight.bin');
      if(await fs.lstat(weight).then(s=>s.isFile(),()=>false))return true;
    }
    return false;
  }
  private async exists(dir:string){
    return fs.lstat(dir).then(s=>s.isDirectory(),()=>false);
  }
  private async check(dir:string,full:boolean,signal?:AbortSignal,files=this.files){
    requireThat(await this.exists(dir),'找不到会议转写包。');
    for(const f of files)await this.checkFile(dir,f,full,signal);
  }
  private async checkFile(dir:string,f:ModelFile,full:boolean,signal?:AbortSignal){
    signal?.throwIfAborted();
    const p=path.join(dir,f.name);
    const stat=await fs.lstat(p);
    requireThat(stat.isFile() && stat.size===f.size && await fs.realpath(p)===path.join(await fs.realpath(dir),f.name),'语音文件不完整。');
    if(!full)return;
    signal?.throwIfAborted();
    const hash=createHash('sha256');
    // Larger reads reduce filesystem round trips while still hashing every byte.
    for await(const chunk of createReadStream(p,{signal,highWaterMark:1024*1024})){
      signal?.throwIfAborted();
      hash.update(chunk);
    }
    requireThat(hash.digest('hex')===f.sha,'语音文件校验失败。');
  }
  async verify(signal?:AbortSignal){
    requireThat(this.state.status==='installed','请先安装会议转写包。');
    try{await this.check(this.root,true,signal)}
    catch(e){
      if(!signal?.aborted)this.update('failed',0,'模型已损坏，请重新下载。');
      throw e;
    }
  }
  install(){
    if(this.task)return this.task;
    requireThat(this.enabled,'这台电脑暂不支持会议转写。');
    if(this.state.status==='installed')return Promise.resolve();
    this.pending=new AbortController();
    this.task=this.download(this.pending.signal).finally(()=>{this.pending=undefined;this.task=undefined});
    return this.task;
  }
  cancel(){if(this.state.status==='downloading')this.pending?.abort()}
  async dispose(){
    this.pending?.abort();
    await this.task;
    if(this.stagedCount){
      this.stagedCount=0;
      await fs.rm(this.root+'.part',{recursive:true,force:true}).catch(()=>{});
    }
  }
  private async transfer(staging:string,signal:AbortSignal){
    const remaining=this.files.slice(this.stagedCount);
    const remainingBytes=fileBytes(remaining);
    let bytes=this.state.total-remainingBytes,last=0;
    this.update('downloading',bytes);
    await fs.mkdir(staging,{recursive:true,mode:0o700});
    const {bsize,bavail}=await fs.statfs(staging);
    if(bsize*bavail<remainingBytes+64*1024*1024)throw Object.assign(new Error(),{code:'ENOSPC'});
    const reuse=await this.exists(this.root);
    for(const f of remaining){
      signal.throwIfAborted();
      const p=path.join(staging,f.name);
      await fs.mkdir(path.dirname(p),{recursive:true,mode:0o700});
      // Copy rather than link, so a failed probe or retry cannot alter the installed files.
      if(reuse && await this.checkFile(this.root,f,true,signal).then(()=>true,()=>false)){
        signal.throwIfAborted();
        await fs.copyFile(path.join(this.root,f.name),p,fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
        bytes+=f.size;
        this.stagedCount++;
        this.update('downloading',bytes);
        continue;
      }
      signal.throwIfAborted();
      const res=await this.fetch(f.url,signal);
      if(!res.ok || !res.body)throw new Error();
      const handle=await fs.open(p,'wx',0o600);
      let size=0,complete=false;
      try{
        for await(const chunk of res.body as unknown as AsyncIterable<Uint8Array>){
          signal.throwIfAborted();
          size+=chunk.length;
          if(size>f.size)throw new Error();
          await handle.writeFile(chunk);
          bytes+=chunk.length;
          if(Date.now()-last>160){this.update('downloading',bytes);last=Date.now()}
        }
        if(size!==f.size)throw new Error();
        complete=true;
      }finally{
        await handle.close();
        if(!complete)await fs.rm(p,{force:true});
      }
      this.stagedCount++;
    }
  }
  private async download(signal:AbortSignal){
    const staging=this.root+'.part',old=this.root+'.previous';
    const upgrading=this.state.status==='outdated';
    let error='下载失败，请检查网络后重试。';
    try{
      if(this.stagedCount){
        const candidates=this.files.slice(0,this.stagedCount);
        this.update('verifying',fileBytes(candidates));
        try{await this.check(staging,true,signal,candidates)}
        catch{
          this.stagedCount=0;
          await fs.rm(staging,{recursive:true,force:true});
          signal.throwIfAborted();
        }
      }
      if(this.stagedCount<this.files.length){
        await this.transfer(staging,signal);
        signal.throwIfAborted();
        this.update('verifying',this.state.total);
        error='文件校验失败，请重新下载。';
        this.stagedCount=0;
        await this.check(staging,true,signal);
        this.stagedCount=this.files.length;
      }
      signal.throwIfAborted();
      error='语音模型启动失败，请重试。';
      await this.probe(staging,signal);
      signal.throwIfAborted();
      error='无法保存会议转写包，请检查文件夹权限后重试。';
      await fs.rm(old,{recursive:true,force:true});
      if(await this.exists(this.root))await fs.rename(this.root,old);
      try{await fs.rename(staging,this.root)}
      catch(e){if(await this.exists(old))await fs.rename(old,this.root);throw e}
      this.stagedCount=0;
      this.update('installed',this.state.total);
      await fs.rm(old,{force:true,recursive:true}).catch(()=>{});
    }catch(e){
      if(signal.aborted)this.stagedCount=0;
      if(!this.stagedCount)await fs.rm(staging,{recursive:true,force:true}).catch(()=>{});
      if(e instanceof AppError && e.code==='MEETING_ENGINE')error=e.message;
      if(signal.aborted)this.update(upgrading?'outdated':'absent');
      else this.update(upgrading?'outdated':'failed',0,(e as NodeJS.ErrnoException).code==='ENOSPC'?'磁盘空间不足，请清理后重试。':error);
    }
  }
  async remove(){
    requireThat(!this.task && this.enabled,'请等待安装完成。');
    this.update('removing',this.state.bytes);
    this.task=this.uninstall().finally(()=>{this.task=undefined});
    await this.task;
  }
  private async uninstall(){
    try{
      this.stagedCount=0;
      for(const dir of [this.root+'.part',this.root+'.previous',this.root])await fs.rm(dir,{recursive:true,force:true});
      this.update('absent');
    }catch{this.update('failed',0,'移除未完成，请检查目录权限。')}
  }
}
