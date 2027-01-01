import {randomBytes,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import type {MobileCommand,MobileStatus} from '../../shared/mobile';
import type {Project} from '../../shared/types';
import type {Store} from '../storage/store';
import {AppError,requireThat} from '../validation';
import {answer} from './answer';
import {PairingInbox,wrapPairing} from './pairing';
import {device,openQuestion,sealResult,windowMs,packetLimit} from './packet';

const login=z.object({accountId:device,deviceId:device,token:z.string().min(16).max(1024).regex(/^[\x21-\x7e]+$/)});
const mailbox=z.object({messages:z.array(z.unknown()).max(128).nullable().transform(value=>value??[])});
const envelope=z.object({from:device,packet:z.string().max(packetLimit)});
type Identity=z.infer<typeof login>&{server:string;email:string};
type Receipt={hash:string;until:number;packet:string;to:string;ids:string[];pending:boolean};
type Grant=Identity&{key:Buffer;pairingNote?:string;projectId:string;version:number;stop:AbortController;cache:Map<string,Receipt>};
const manualCode=(grant:Grant)=>'J1.'+grant.deviceId+'.'+grant.key.toString('base64url');
const invalid='请填写 HTTPS 服务地址，只含域名和可选端口。';

function origin(value:string,loopback:boolean){
  let url:URL;
  try{url=new URL(value);}catch{throw new AppError('INVALID',invalid);}
  requireThat(!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash
    &&/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value)
    &&(url.protocol==='https:'||loopback&&url.protocol==='http:'&&url.hostname==='127.0.0.1'),invalid);
  return url.origin;
}

class Expired extends Error {}
async function request(server:string,path:string,signal:AbortSignal,body?:unknown,token?:string){
  const poll=path==='/v1/poll?wait=20';
  const timeout=AbortSignal.timeout(poll?30000:path==='/v1/logout'?2000:12000);
  const response=await fetch(server+path,{
    method:poll?'GET':'POST',redirect:'error',credentials:'omit',cache:'no-store',
    signal:AbortSignal.any([signal,timeout]),
    headers:{...(poll?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{})},
    body:poll?undefined:JSON.stringify(body??{})
  });
  if(!response.ok){
    await response.body?.cancel();
    if(token&&(response.status===401||poll&&response.status===403))throw new Expired();
    // A removed handset must not block the next phone's mailbox.
    if(path==='/v1/send'&&[403,404,410].includes(response.status))return false;
    throw new Error('relay error');
  }
  if(!poll&&path!=='/v1/auth/verify'){await response.body?.cancel();return;}
  if(poll&&response.status===204)return {messages:[]};
  const reader=response.body?.getReader();
  if(!reader)throw new Error('empty response');
  const blocks:Buffer[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>(poll?3*1024*1024:8192))throw new Error('large response');
      blocks.push(Buffer.from(value));
    }
  }finally{await reader.cancel();}
  return JSON.parse(Buffer.concat(blocks).toString()) as unknown;
}

// All credentials and pending replies belong solely to this process. No inbound
// socket and no access to AppService.call, model clients or the filesystem.
export class MobileLink {
  private readonly inbox=new PairingInbox();
  private identity?:Identity;
  private grant?:Grant;
  private signing?:AbortController;
  private challenge?:{server:string;email:string};
  private note='未开启';
  private closed=false;

  constructor(private store:Store,private readonly loopback=false){}

  private revoke(){
    this.inbox.clear();
    const grant=this.grant;
    this.grant=undefined;
    if(grant){
      grant.stop.abort();
      grant.key.fill(0);
      grant.cache.clear();
    }
  }
  private stop(note:string,logout=true){
    const previous=this.identity;
    this.identity=undefined;
    this.challenge=undefined;
    this.signing?.abort();
    this.signing=undefined;
    this.revoke();
    this.note=note;
    if(previous&&logout){
      return request(previous.server,'/v1/logout',new AbortController().signal,{},previous.token).catch(()=>{});
    }
  }
  async dispose(){
    this.closed=true;
    await this.stop('已关闭');
  }
  // Also called on committed project mutations. Reopening an archived project
  // must never reactivate its former grant.
  validate(){
    const grant=this.grant;
    if(!grant)return;
    try{
      const project=this.store.get<Project>('projects',grant.projectId);
      if(project&&!project.archived&&project.version===grant.version)return project;
    }catch{/* Failure to verify scope also revokes the active grant. */}
    void this.stop('项目已变更、归档或不可用，请重新登录授权。');
  }
  private state():MobileStatus{
    return {pending:this.inbox.status(),pairingNote:this.grant?.pairingNote,
      signedIn:!!this.identity,enabled:!!this.grant,projectId:this.grant?.projectId,
      server:this.identity?.server,email:this.identity?.email,note:this.note};
  }

  async command(input:MobileCommand):Promise<MobileStatus>{
    requireThat(!this.closed,'手机连接已关闭。');
    this.validate();
    if(input.type==='pause'){
      void this.stop('已暂停，重新开启需再次登录。');
    }else if(input.type==='pairing'){
      requireThat(this.grant,'请先开启只读查询。');
      return {...this.state(),pairing:manualCode(this.grant)};
    }else if(input.type==='approve'||input.type==='reject'){
      const grant=this.grant;
      const applicant=this.inbox.take(input.id);
      requireThat(grant&&applicant,'申请已失效，请在手机上重新申请。');
      const approve=input.type==='approve';
      try{
        const packet=approve?wrapPairing(applicant,manualCode(grant)):'r1.'+applicant.id;
        // Never put a pairing response into the retry cache used for task replies.
        const delivered=await request(grant.server,'/v1/send',grant.stop.signal,{to:applicant.from,packet},grant.token);
        grant.stop.signal.throwIfAborted();
        if(delivered===false)throw new Error('phone unavailable');
        grant.pairingNote=approve?'已批准，请在手机上查看配对结果。':'已拒绝本次配对。';
      }catch(error){
        if(error instanceof Expired&&this.grant===grant)void this.stop('登录已失效，请重新登录。',false);
        throw new AppError('INVALID','未确认配对结果，请在手机上重新申请。');
      }
    }else if(input.type==='code'||input.type==='verify'){
      requireThat(!this.identity&&!this.signing,'已登录或正在处理，请勿重复操作。');
      const server=origin(input.server,this.loopback),email=input.email.trim().toLowerCase();
      if(input.type==='verify')requireThat(this.challenge?.server===server&&this.challenge.email===email,'请先向当前邮箱发送验证码。');
      const op=this.signing=new AbortController();
      try{
        if(input.type==='code'){
          this.challenge=undefined;
          await request(server,'/v1/auth/code',op.signal,{email,role:'desktop'});
          op.signal.throwIfAborted();
          this.challenge={server,email};
          this.note='验证码已发送，请查收邮箱。';
        }else{
          const auth=login.parse(await request(server,'/v1/auth/verify',op.signal,{email,code:input.code,role:'desktop',replace:true}));
          op.signal.throwIfAborted();
          this.identity={...auth,server,email};
          this.challenge=undefined;
          this.note='已登录，选择一个项目后开启查询。';
        }
      }catch{
        throw new AppError('INVALID',input.type==='code'?'无法发送验证码，请检查服务地址和邮箱。':'登录失败，请核对验证码或重新获取。');
      }finally{if(this.signing===op)this.signing=undefined;}
    }else if(input.type==='enable'||input.type==='reset'){
      const projectId=input.type==='enable'?input.projectId:this.grant?.projectId;
      requireThat(this.identity&&projectId,'请先登录并选择项目。');
      if(input.type==='enable')requireThat(!this.grant,'请先暂停当前授权。');
      const project=this.store.get<Project>('projects',projectId);
      requireThat(project&&!project.archived,'项目已归档或不可用。');
      const key=randomBytes(32);
      this.revoke();
      const grant:Grant={...this.identity,projectId,version:project.version,key,cache:new Map(),stop:new AbortController()};
      this.grant=grant;
      this.note='只读查询已开启，正在连接。';
      void this.run(grant);
    }
    return this.state();
  }

  private receive(grant:Grant,message:unknown){
    const entry=envelope.safeParse(message);
    if(!entry.success)return;
    const {from,packet}=entry.data;
    if(packet.startsWith('p1.')){
      if(this.grant===grant&&this.validate())this.inbox.receive(grant,from,packet);
      return;
    }
    const question=openQuestion(grant,from,packet);
    if(!question)return;
    const {id,text}=question;
    const project=this.validate();
    if(!project||this.grant!==grant)return;
    const key=from+':'+id;
    const hash=createHash('sha256').update(text).digest('hex');
    const prior=grant.cache.get(key);
    if(prior){
      // A conflicting reuse of an ID must never receive the earlier answer.
      if(prior.hash===hash)prior.pending=true;
      return;
    }
    if(grant.cache.size>=64)return;
    let result:ReturnType<typeof answer>;
    try{
      result=answer(this.store,project,text);
    }catch{
      result={ids:[],reply:{outcome:'failed',spoken:'这次未能读取项目待办。',summary:'请稍后重新查询。',evidence:[]}};
    }
    const sealed=sealResult(grant,from,id,result.reply);
    grant.cache.set(key,{hash,ids:result.ids,to:from,pending:true,packet:sealed,until:Date.now()+windowMs});
  }

  private async flush(grant:Grant){
    for(const [key,item] of grant.cache){
      if(item.until<=Date.now()){grant.cache.delete(key);continue;}
      if(!item.pending)continue;
      if(this.grant!==grant||!this.validate())return;
      if(item.ids.some(id=>!this.store.activeProjectTask(grant.projectId,id))){
        item.pending=false;
        continue;
      }
      await request(grant.server,'/v1/send',grant.stop.signal,{to:item.to,packet:item.packet},grant.token);
      item.pending=false;
    }
  }

  private async run(grant:Grant){
    const {signal}=grant.stop;
    let backoff=1000;
    while(this.grant===grant&&!signal.aborted){
      try{
        await this.flush(grant);
        signal.throwIfAborted();
        const response=await request(grant.server,'/v1/poll?wait=20',signal,undefined,grant.token);
        signal.throwIfAborted();
        const {messages}=mailbox.parse(response);
        this.note='只读查询已开启，等待手机提问。';
        for(const message of messages){
          if(signal.aborted)return;
          this.receive(grant,message);
        }
        await this.flush(grant);
        signal.throwIfAborted();
        backoff=1000;
        await delay(messages.length?100:350,undefined,{signal});
      }catch(error){
        if(signal.aborted||this.grant!==grant)return;
        if(error instanceof Expired){void this.stop('登录已失效，请重新登录。',false);return;}
        this.note='连接暂时中断，正在重连。';
        await delay(backoff,undefined,{signal}).catch(()=>{});
        backoff=Math.min(30000,backoff*2);
      }
    }
  }
}
