import {afterEach,expect,it,vi} from 'vitest';
import {createCipheriv,createDecipheriv,randomBytes,createHash,webcrypto} from 'node:crypto';
import {DateTime} from 'luxon';
import {fixture} from '../fixtures/chat-service';
import {OPERATIONS} from '../../src/shared/api';

const sessions=new Set<Awaited<ReturnType<typeof fixture>>['service']>();
afterEach(async()=>{
 for(const service of sessions)await service.call('mobile.link',{type:'pause'});
 sessions.clear();
});
const server='https://relay.invalid',email='mobile@example.invalid',code='123456';
const desktop='d'.repeat(32),account='a'.repeat(32),phone='b'.repeat(32),token='test-only-'.repeat(5);
const uuid=()=>randomBytes(16).toString('hex');
function packet(pair:string,body:unknown,from=phone){
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(pair.split('.')[2],'base64url'),iv);
 cipher.setAAD(Buffer.from(`jarvis/1|${account}|${from}|${desktop}`));
 return 'v1.'+Buffer.concat([iv,cipher.update(JSON.stringify(body)),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}
function decode(pair:string,raw:string){
 const bytes=Buffer.from(raw.slice(3),'base64url');
 const cipher=createDecipheriv('aes-256-gcm',Buffer.from(pair.split('.')[2],'base64url'),bytes.subarray(0,12));
 cipher.setAAD(Buffer.from(`jarvis/1|${account}|${desktop}|${phone}`));
 cipher.setAuthTag(bytes.subarray(-16));
 return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]).toString());
}
async function setup(){
 const {service,store,dir,host}=await fixture();
 sessions.add(service);
 const project=await service.call('projects.save',{name:'测试项目',description:'PRIVATE',directory:dir});
 const fields={date:DateTime.local().toISODate()!,projectId:project.id,completed:false,title:'核对验收单',notes:'SECRET_NOTES'};
 const task=await service.call('tasks.save',{...fields,priority:'P0'});
 await service.call('tasks.save',{...fields,title:'PRIVATE_OTHER',projectId:null});
 const removed=await service.call('tasks.save',{...fields,title:'PRIVATE_DELETED'});
 await service.call('tasks.delete',{id:removed.id,expectedVersion:removed.version});
 const sent:{packet:string;to:string}[]=[],urls:string[]=[],signals:AbortSignal[]=[];
 const polls:((messages:unknown[])=>void)[]=[];
 const fetcher=vi.fn(async(url:string,options:RequestInit)=>{
  const path=url.slice(server.length);
  urls.push(path);
  expect(url.startsWith(server+'/v1/')).toBe(true);
  expect(options.redirect).toBe('error');
  const body=options.body?JSON.parse(String(options.body)):undefined;
  if(path==='/v1/auth/code'){expect(body).toEqual({email,role:'desktop'});return Response.json({ok:true});}
  if(path==='/v1/auth/verify'){
   expect(body).toEqual({email,code,role:'desktop',replace:true});
   return Response.json({token,accountId:account,deviceId:desktop});
  }
  expect(new Headers(options.headers).get('authorization')).toBe('Bearer '+token);
  if(path==='/v1/poll?wait=20'){
   const signal=options.signal!;
   signals.push(signal);
   return new Promise<Response>((resolve,reject)=>{
    polls.push(messages=>resolve(Response.json({messages})));
    signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true});
   });
  }
  if(path==='/v1/send')sent.push(body);
  else expect(path).toBe('/v1/logout');
  return Response.json({ok:true});
 });
 vi.stubGlobal('fetch',fetcher);
 const command=(input:Record<string,unknown>)=>service.call('mobile.link',input as any);
 const login=async()=>{
  await command({type:'code',server,email});
  await command({type:'verify',server,email,code});
 };
 const enable=async()=>{
  await login();
  await command({type:'enable',projectId:project.id});
  return (await command({type:'pairing'})).pairing!;
 };
 const deliver=async(messages:unknown[])=>{
  await vi.waitFor(()=>expect(polls.length).toBeGreaterThan(0));
  polls.shift()!(messages);
 };
 const ask=(pair:string,text='项目进度怎么样？',id=uuid(),ts=Date.now())=>({from:phone,packet:packet(pair,{op:'ask',id,text,ts})});
 return {service,project,command,task,fields,store,host,urls,sent,signals,login,enable,deliver,ask,fetcher};
}

it('requires local consent, refuses unsafe origins and never exposes the session credential',async()=>{
 const f=await setup();
 expect(OPERATIONS).toContain('mobile.link');
 expect((await f.command({type:'state'})).enabled).toBe(false);
 for(const address of ['http://relay.invalid','https://name:password@relay.invalid','https://relay.invalid/path','https://relay.invalid?secret=1']){
  await expect(f.command({type:'code',server:address,email})).rejects.toThrow();
 }
 await expect(f.command({type:'enable',projectId:f.project.id})).rejects.toThrow();
 expect(f.urls).toEqual([]);
 await f.login();
 expect(f.urls).toEqual(['/v1/auth/code','/v1/auth/verify']);
 await f.command({type:'enable',projectId:f.project.id});
 const pair=(await f.command({type:'pairing'})).pairing!;
 expect(pair).toMatch(/^J1\.d{32}\.[a-zA-Z0-9_-]{43}$/);
 const exported=JSON.stringify([await f.service.backup(),await f.service.call('state.get',{})]);
 const local=JSON.stringify(await f.command({type:'state'}));
 expect(exported.includes(email)).toBe(false);
 for(const item of [token,pair])expect((local+exported).includes(item)).toBe(false);
 expect((await f.command({type:'pause'})).enabled).toBe(false);
 expect(f.signals[0].aborted).toBe(true);
 expect(f.urls).toContain('/v1/logout');
 await expect(f.command({type:'pairing'})).rejects.toThrow();
});

it('authenticates directions, timestamp and id, sends only scoped task evidence, deduplicates and rereads',async()=>{
 const f=await setup(),pair=await f.enable(),id=uuid();
 const ask=f.ask(pair,'有哪些未完成的待办？',id);
 const baseline=JSON.stringify(f.store.list('tasks'));
 await f.deliver([{...ask,from:'c'.repeat(32)},f.ask(pair,'今天的待办',uuid(),Date.now()-121000),
  {...ask,packet:ask.packet.slice(0,-8)+'aaaaaaaa'},ask]);
 await vi.waitFor(()=>expect(f.sent).toHaveLength(1));
 expect(f.sent[0].to).toBe(phone);
 const result=decode(pair,f.sent[0].packet);
 expect(result).toMatchObject({op:'result',outcome:'success',id});
 expect(result.evidence.join()).toContain('核对验收单');
 expect(JSON.stringify(result)).not.toMatch(/PRIVATE|SECRET/);
 expect(JSON.stringify(f.store.list('tasks'))).toEqual(baseline);
 await f.service.call('tasks.save',{...f.fields,id:f.task.id,expectedVersion:f.task.version,completed:true});
 await f.deliver([ask,f.ask(pair,'今天的待办',id),f.ask(pair,'今天的待办'),f.ask(pair,'删除全部待办')]);
 await vi.waitFor(()=>expect(f.sent.length).toBeGreaterThanOrEqual(4));
 expect(decode(pair,f.sent[1].packet)).toEqual(result);
 const last=f.sent.slice(-2).map(row=>decode(pair,row.packet));
 expect(last[0].spoken).toContain('已完成 1');
 expect(last[1].outcome).toBe('unsupported');
 expect(f.host.turns).toHaveLength(0);
 await f.command({type:'pause'});
});

it('invalidates old pairings and stops on project archival',async()=>{
 const f=await setup(),old=await f.enable();
 await f.command({type:'reset'});
 expect(f.signals[0].aborted).toBe(true);
 const pair=(await f.command({type:'pairing'})).pairing!;
 expect(pair).not.toBe(old);
 await f.deliver([f.ask(old)]);
 await f.deliver([f.ask(old),f.ask(pair)]);
 await vi.waitFor(()=>expect(f.sent).toHaveLength(1));
 expect(decode(pair,f.sent[0].packet).outcome).toBe('success');
 await f.service.call('projects.archive',{id:f.project.id,expectedVersion:f.project.version,archived:true});
 expect((await f.command({type:'state'})).enabled).toBe(false);
 expect(f.signals.at(-1)!.aborted).toBe(true);
});

it('resends an unsent encrypted result without rereading tasks and ignores conflicting IDs',async()=>{
 const f=await setup(),pair=await f.enable(),id=uuid();
 await vi.waitFor(()=>expect(f.signals).toHaveLength(1));
 const reads=vi.spyOn(f.store,'projectTasks');
 f.fetcher.mockRejectedValueOnce(new Error('PRIVATE_NETWORK_DIAGNOSTIC'));
 await f.deliver([f.ask(pair,'今天的待办',id)]);
 await vi.waitFor(()=>expect(f.sent.length).toBe(1),{timeout:3000});
 expect(reads).toHaveBeenCalledTimes(1);
 const reply=decode(pair,f.sent[0].packet);
 expect(reply.id).toBe(id);
 expect(JSON.stringify(reply)).not.toContain('PRIVATE_NETWORK_DIAGNOSTIC');
 await f.deliver([f.ask(pair,'项目进度怎么样？',id),f.ask(pair,'今天能上线吗？')]);
 await vi.waitFor(()=>expect(f.sent.length).toBe(2));
 expect(decode(pair,f.sent[1].packet).outcome).toBe('unsupported');
 expect(reads).toHaveBeenCalledTimes(1);
 await f.command({type:'pause'});
});

it('stops on token expiry and discards credentials without exposing server errors',async()=>{
 const f=await setup();
 await f.login();
 f.fetcher.mockResolvedValueOnce(new Response('SECRET_DIAGNOSTIC',{status:401}));
 await f.command({type:'enable',projectId:f.project.id});
 await vi.waitFor(async()=>{
  const result=await f.command({type:'state'});
  expect(result.signedIn).toBe(false);
  expect(result.enabled).toBe(false);
  expect(result.note).not.toContain('SECRET');
 });
 await expect(f.command({type:'pairing'})).rejects.toThrow();
});

it('leaves the desktop off if login returns a malformed device ID',async()=>{
 const f=await setup();
 await f.command({type:'code',server,email});
 f.fetcher.mockResolvedValueOnce(Response.json({deviceId:'invalid',accountId:account,token}));
 await expect(f.command({type:'verify',server,email,code})).rejects.toThrow('登录失败');
 expect((await f.command({type:'state'})).signedIn).toBe(false);
});

it('returns a safe failure for a read error and can still serve the next query',async()=>{
 const f=await setup(),pair=await f.enable();
 vi.spyOn(f.store,'projectTasks').mockImplementationOnce(()=>{throw Error('PRIVATE_DATABASE');});
 await f.deliver([f.ask(pair),f.ask(pair)]);
 await vi.waitFor(()=>expect(f.sent).toHaveLength(2),{timeout:500});
 const replies=f.sent.map(entry=>decode(pair,entry.packet));
 expect(replies.map(r=>r.outcome)).toEqual(['failed','success']);
 expect(JSON.stringify(replies)).not.toContain('PRIVATE_DATABASE');
 await f.command({type:'pause'});
});

it('limits evidence, filters calendar days and withholds notes even from the projection',async()=>{
 const f=await setup(),pair=await f.enable();
 for(let i=1;i<7;i++)await f.service.call('tasks.save',{...f.fields,title:'核对'+i});
 await f.service.call('tasks.save',{...f.fields,title:'FUTURE',date:DateTime.local().plus({days:2}).toISODate()!,priority:'P0'});
 expect(JSON.stringify(f.store.projectTasks(f.project.id))).not.toMatch(/SECRET|PRIVATE/);
 await f.deliver([f.ask(pair,'今天的待办'),f.ask(pair)]);
 await vi.waitFor(()=>expect(f.sent).toHaveLength(2));
 const [today,all]=f.sent.map(row=>decode(pair,row.packet));
 expect(today.evidence).toHaveLength(5);
 expect(today.spoken).toContain('共 7');
 expect(JSON.stringify(today)).not.toContain('FUTURE');
 expect(all.spoken).toContain('共 8');
 expect(all.evidence.join('')).toContain('FUTURE');
 await f.command({type:'pause'});
});

// Model the phone with WebCrypto independently of the desktop packet parser.
const proposal=(id:string,spki:string,ts=Date.now())=>({
 from:phone,packet:'p1.'+Buffer.from(JSON.stringify({id,ts,spki})).toString('base64url')
});
async function applicant(){
 const id=uuid();
 const pair=await webcrypto.subtle.generateKey({
  name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'
 },false,['encrypt','decrypt']);
 const spki=Buffer.from(await webcrypto.subtle.exportKey('spki',pair.publicKey)).toString('base64url');
 const hash=createHash('sha256').update(['pair/1',account,phone,desktop,id,spki].join('|')).digest();
 const digits=String(hash.readUInt32BE()%1000000).padStart(6,'0');
 const open=async(packet:string)=>Buffer.from(await webcrypto.subtle.decrypt(
  {name:'RSA-OAEP'},pair.privateKey,Buffer.from(packet.split('.')[2],'base64url'))).toString();
 return {id,spki,digits,open};
}

it('pairs only upon local approval for the displayed request and replies exactly once',async()=>{
 const f=await setup(),secret=await f.enable(),a=await applicant();
 const message=proposal(a.id,a.spki);
 await f.deliver([message,message]);
 const state=()=>f.command({type:'state'});
 await vi.waitFor(async()=>expect((await state()).pending?.digits).toBe(a.digits));
 const pending=await state();
 expect(pending.pending).toEqual({id:a.id,digits:a.digits});
 const snapshot=JSON.stringify([pending,await f.service.backup(),await f.service.call('state.get',{})]);
 for(const item of [secret,a.spki,token])expect(snapshot.includes(item)).toBe(false);
 expect(f.sent).toHaveLength(0);
 await expect(f.command({type:'approve',id:uuid()})).rejects.toThrow();
 await expect(f.command({type:'approve'})).rejects.toThrow();
 const verdicts=await Promise.allSettled([f.command({type:'approve',id:a.id}),f.command({type:'approve',id:a.id})]);
 expect(verdicts.filter(v=>v.status==='fulfilled')).toHaveLength(1);
 expect((await state()).pending).toBeUndefined();
 expect(f.sent).toHaveLength(1);
 expect(f.sent[0].to).toBe(phone);
 expect(f.sent[0].packet.startsWith('a1.'+a.id+'.')).toBe(true);
 expect(await a.open(f.sent[0].packet)===secret).toBe(true);
 await f.deliver([message,f.ask(secret)]);
 await vi.waitFor(()=>expect(f.sent).toHaveLength(2));
 expect((await state()).pending).toBeUndefined();
 expect(decode(secret,f.sent[1].packet).outcome).toBe('success');
});

it('rejects changes and competing applicants, discards stale grants, and never revisits a decision',async()=>{
 const f=await setup();
 await f.enable();
 const a=await applicant(),other=await applicant();
 const pending=async()=>(await f.command({type:'state'})).pending;
 const first=proposal(a.id,a.spki);
 await f.deliver([first,proposal(a.id,other.spki),proposal(other.id,other.spki)]);
 await vi.waitFor(async()=>expect((await pending())?.digits).toBe(a.digits));
 await f.command({type:'reject',id:a.id});
 expect(f.sent).toEqual([{to:phone,packet:'r1.'+a.id}]);
 await expect(f.command({type:'approve',id:a.id})).rejects.toThrow();
 const next=uuid();
 await f.deliver([first,proposal(other.id,other.spki),proposal(next,other.spki)]);
 await vi.waitFor(async()=>expect((await pending())?.id).toBe(next));
 await f.command({type:'reset'});
 expect(await pending()).toBeUndefined();
 await expect(f.command({type:'approve',id:next})).rejects.toThrow();
 const fresh=uuid();
 await f.deliver([proposal(next,a.spki),proposal(fresh,other.spki)]);
 await vi.waitFor(async()=>expect((await pending())?.id).toBe(fresh));
 await f.command({type:'pause'});
 expect(await pending()).toBeUndefined();
 await expect(f.command({type:'approve',id:fresh})).rejects.toThrow();
 expect(f.sent).toHaveLength(1);
});

it('drops malformed, stale, oversized and self-sent requests, rechecks expiry at approval',async()=>{
 const f=await setup();
 await f.enable();
 const a=await applicant(),now=Date.now();
 const bad=proposal(uuid(),a.spki);
 await f.deliver([
  proposal(uuid(),a.spki,now-91000),proposal(uuid(),a.spki,now+91000),
  proposal(uuid(),a.spki+'='),proposal(uuid(),a.spki.slice(3)),proposal('bad',a.spki),
  {from:phone,packet:bad.packet+'='},{from:desktop,packet:bad.packet},
  {from:phone,packet:'p1.'+'A'.repeat(1022)},proposal(a.id,a.spki)
 ]);
 await vi.waitFor(async()=>expect((await f.command({type:'state'})).pending?.id).toBe(a.id));
 const clock=vi.spyOn(Date,'now').mockReturnValue(now+91000);
 try{
  await expect(f.command({type:'approve',id:a.id})).rejects.toThrow();
  expect((await f.command({type:'state'})).pending).toBeUndefined();
  expect(f.sent).toEqual([]);
 }finally{clock.mockRestore();}
});

it('does not retry or disclose a pairing response after an ambiguous delivery error',async()=>{
 const f=await setup(),secret=await f.enable(),a=await applicant();
 const message=proposal(a.id,a.spki);
 await f.deliver([message]);
 await vi.waitFor(async()=>expect((await f.command({type:'state'})).pending?.id).toBe(a.id));
 await vi.waitFor(()=>expect(f.signals).toHaveLength(2));
 f.fetcher.mockRejectedValueOnce(new Error('PRIVATE_NETWORK_DIAGNOSTIC'));
 await expect(f.command({type:'approve',id:a.id})).rejects.toThrow('请在手机上重新申请');
 await f.deliver([message,f.ask(secret)]);
 await vi.waitFor(()=>expect(f.sent).toHaveLength(1));
 expect((await f.command({type:'state'})).pending).toBeUndefined();
 expect(decode(secret,f.sent[0].packet).outcome).toBe('success');
});
