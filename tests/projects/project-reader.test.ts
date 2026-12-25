import {afterEach,it,expect,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {captureLocalRoot,projectBasics,queryProject} from '../../src/main/projects/project-reader';
import {GitHub} from '../../src/main/projects/github';
const roots:string[]=[];
const signal=()=>new AbortController().signal;
const budget=()=>({gets:0,elapsedMs:0,characters:0});
async function fixture(){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-reader-')));roots.push(root);return root;}
afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllGlobals();for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});});
it('automatically supplies bounded local source basics and queries current project files',async()=>{const directory=await fixture();await fs.mkdir(path.join(directory,'src'));await fs.writeFile(path.join(directory,'README.md'),'PROJECT_README_SENTINEL');await fs.writeFile(path.join(directory,'src','code.ts'),'const context = "UNIQUE_PROJECT_VALUE";');const binding={local:await captureLocalRoot(directory,signal())},b=budget();const basic=await projectBasics(binding,null,signal(),()=>{},b);expect(basic.text).toContain('PROJECT_README_SENTINEL');expect(basic.text).not.toContain(directory);expect(basic.text).toContain('local');const result=await queryProject(binding,null,signal(),()=>{},b,{source:'local',operation:'read',path:'src/code.ts'});expect(JSON.stringify(result)).toContain('UNIQUE_PROJECT_VALUE');expect(JSON.stringify(result)).not.toContain(directory);expect(b.characters).toBeGreaterThan(0);});
const ref={provider:'github' as const,connectionId:'fixture',repositoryId:12,owner:'synthetic',name:'fixture',defaultBranch:'main'},sha='a'.repeat(40),blob='b'.repeat(40),codeBlob='c'.repeat(40);
function remote(options:{fork?:boolean;badReadme?:boolean;mode?:string;truncated?:boolean;hugeTree?:boolean}={}){const requests:string[]=[];const mock=vi.fn(async(url:string,init?:RequestInit)=>{requests.push(url);expect(init).toMatchObject({method:'GET',redirect:'error',credentials:'omit'});if(url.endsWith('/synthetic/fixture'))return Response.json({id:12,owner:{login:'synthetic'},name:'fixture',default_branch:'main',description:null,private:true,...(options.fork===undefined?{}:{fork:options.fork}),parent:{id:3,owner:{login:'upstream'},name:'original',temp_clone_token:'PRIVATE_TOKEN'}});if(url.includes('/commits/'))return new Response(sha);if(url.includes('/git/trees/'))return options.hugeTree?new Response('x'.repeat(2*1024*1024+1)):Response.json({tree:[{path:'README.md',type:'blob',mode:options.mode??'100644',sha:blob,size:options.badReadme?65537:30},{path:'src',type:'tree',mode:'040000',sha:'d'.repeat(40)},{path:'src/code.ts',type:'blob',mode:'100644',sha:codeBlob,size:40},{path:'.env',type:'blob',mode:'100644',sha:'e'.repeat(40),size:10}],truncated:options.truncated??false});if(url.includes('/git/blobs/')){const text=url.endsWith(blob)?'REMOTE_README_REFERENCE':'const target = "REMOTE_UNIQUE_VALUE";';return Response.json({size:Buffer.byteLength(text),encoding:'base64',content:Buffer.from(text).toString('base64'),download_url:'https://evil.invalid'});}throw new Error('Unexpected fixture route');});vi.stubGlobal('fetch',mock);return {client:new GitHub('SYNTHETIC_TOKEN'),requests,mock};}
it.each([true,false,undefined])('includes GitHub fork %j as verified metadata and queries only pinned regular blobs',async fork=>{const {client,requests}=remote({fork}),b=budget();const basic=await projectBasics({github:{ref,commit:null}},client,signal(),()=>{},b);expect(basic.text).toContain('Fork: '+(fork??'unknown'));expect(basic.text).toContain('github synthetic/fixture');expect(basic.text).toContain(sha);expect(basic.text).toContain('REMOTE_README_REFERENCE');expect(basic.text).not.toContain('PRIVATE_TOKEN');const result=await queryProject(basic.binding,client,signal(),()=>{},b,{source:'github',operation:'read',path:'src/code.ts'});expect(JSON.stringify(result)).toContain('REMOTE_UNIQUE_VALUE');expect(requests.every(url=>url.startsWith('https://api.github.com/repos/synthetic/fixture'))).toBe(true);expect(requests.filter(url=>url.includes('/git/trees/')).every(url=>url.includes(sha))).toBe(true);expect(requests.some(url=>url.includes('/contents/')||url.includes('evil.invalid'))).toBe(false);expect(b.gets).toBe(requests.length);});
it.each([{badReadme:true},{hugeTree:true}])('retains fork facts when automatic discovery/readme is unavailable %j',async options=>{const {client}=remote({...options,fork:true});const result=await projectBasics({github:{ref,commit:null}},client,signal(),()=>{},budget());expect(result.text).toContain('Fork: true');expect(result.text).toContain('upstream/original');expect(result.text).toMatch(/unavailable/);});
it.each(['120000','160000'])('does not dereference GitHub nonregular tree mode %s',async mode=>{const {client,requests}=remote({mode});const binding={github:{ref,commit:sha}};const result=await queryProject(binding,client,signal(),()=>{},budget(),{source:'github',operation:'read',path:'README.md'});expect(result).toHaveProperty('error');expect(requests.some(url=>url.includes('/git/blobs/'))).toBe(false);});
it('reports bounded tree discovery and search coverage, literal matches and pinned paths',async()=>{const {client}=remote({truncated:true});const result:any=await queryProject({github:{ref,commit:sha}},client,signal(),()=>{},budget(),{source:'github',operation:'search',path:'src',query:'REMOTE_UNIQUE_VALUE'});expect(result).toMatchObject({returned:1,truncated:true,examined:{files:1}});expect(result.matches[0]).toMatchObject({path:'src/code.ts',line:1});expect(result.coverage).toContain('bounded');});
it.each(['../outside','/etc/passwd','C:outside','src\\code.ts','a/../b','a?x','a#x','.env','src/.git/config','secrets.txt','keys/private.pem','node_modules/file.js','a/'.repeat(10)+'x'])('blocks invalid or sensitive query path %s',async value=>{const root=await fixture();const binding={local:await captureLocalRoot(root,signal())};await expect(queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'read',path:value})).rejects.toMatchObject({code:'SECURITY'});});
it('excludes hidden, secret and build entries while permitting ordinary public config',async()=>{const root=await fixture();for(const name of ['.env','secrets.txt','token.json','private.key','package.json'])await fs.writeFile(path.join(root,name),'TEXT');await fs.mkdir(path.join(root,'node_modules'));const result:any=await queryProject({local:await captureLocalRoot(root,signal())},null,signal(),()=>{},budget(),{source:'local',operation:'list',path:''});expect(result.entries).toEqual([{path:'package.json',type:'file'}]);});
it('refuses a stored canonical project root replaced by an outside symlink before capture',async()=>{const root=await fixture(),outside=await fixture();await fs.writeFile(path.join(outside,'README.md'),'OUTSIDE_SECRET');await fs.rm(root,{recursive:true});await fs.symlink(outside,root);await expect(captureLocalRoot(root,signal())).rejects.toMatchObject({code:'SECURITY'});});
it('rejects symlink files, symlink ancestors and changed roots without leaking content',async()=>{const root=await fixture(),outside=await fixture();await fs.writeFile(path.join(outside,'file.txt'),'OUTSIDE_SECRET');const binding={local:await captureLocalRoot(root,signal())};await fs.symlink(path.join(outside,'file.txt'),path.join(root,'link.txt'));await fs.symlink(outside,path.join(root,'linked'));for(const value of ['link.txt','linked/file.txt'])await expect(queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'read',path:value})).rejects.toMatchObject({code:'SECURITY'});const old=root+'-old';roots.push(old);await fs.rename(root,old);await fs.mkdir(root);await expect(queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'list',path:''})).rejects.toMatchObject({code:'CONFLICT'});});
it('rejects deterministic parent swap between realpath and open BEFORE reading the outside handle',async()=>{const root=await fixture(),outside=await fixture();await fs.mkdir(path.join(root,'src'));await fs.writeFile(path.join(root,'src','code.txt'),'SAFE_TEXT');await fs.writeFile(path.join(outside,'code.txt'),'OUTSIDE_SECRET');const binding={local:await captureLocalRoot(root,signal())},original=fs.open.bind(fs);let readSpy:ReturnType<typeof vi.spyOn>|undefined;vi.spyOn(fs,'open').mockImplementation(async(...args:any[])=>{if(args[0]===path.join(root,'src','code.txt')){await fs.rename(path.join(root,'src'),path.join(root,'original-src'));await fs.symlink(outside,path.join(root,'src'));}const handle=await(original as any)(...args);readSpy=vi.spyOn(handle,'read');return handle;});await expect(queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'read',path:'src/code.txt'})).rejects.toMatchObject({code:'CONFLICT'});expect(readSpy).not.toHaveBeenCalled();});
it('opens raced FIFO nonblocking and rejects it without reading',async()=>{const root=await fixture();await fs.writeFile(path.join(root,'file.txt'),'SAFE');const binding={local:await captureLocalRoot(root,signal())},original=fs.open.bind(fs);let reads:ReturnType<typeof vi.spyOn>|undefined;vi.spyOn(fs,'open').mockImplementation(async(...args:any[])=>{expect(args[1]&constants.O_NONBLOCK).not.toBe(0);expect(args[1]&constants.O_NOFOLLOW).not.toBe(0);await fs.unlink(path.join(root,'file.txt'));execFileSync('/usr/bin/mkfifo',[path.join(root,'file.txt')]);const handle=await(original as any)(...args);reads=vi.spyOn(handle,'read');return handle;});await expect(queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'read',path:'file.txt'})).rejects.toMatchObject({code:'CONFLICT'});expect(reads).not.toHaveBeenCalled();});
it.each([Buffer.from([0xc0,0x80]),Buffer.from('BINARY\0DATA'),Buffer.from('-----BEGIN PRIVATE KEY-----\nPRIVATE'),Buffer.from('apiKey = "'+'A'.repeat(30)+'"')])('reports unsafe file without returning its bytes %j',async bytes=>{const root=await fixture();await fs.writeFile(path.join(root,'file.txt'),bytes);const result:any=await queryProject({local:await captureLocalRoot(root,signal())},null,signal(),()=>{},budget(),{source:'local',operation:'read',path:'file.txt'});expect(result).toHaveProperty('error');expect(result.text).toBeUndefined();});
it('bounds read offsets, search candidates/list output and cumulative budgets',async()=>{const root=await fixture();await fs.writeFile(path.join(root,'long.txt'),'TARGET'.repeat(3000));for(let i=0;i<12;i++)await fs.writeFile(path.join(root,`${i}.txt`),'TARGET');const binding={local:await captureLocalRoot(root,signal())};const first:any=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'read',path:'long.txt'});expect(first).toMatchObject({returned:12000,nextOffset:12000,truncated:true});const second:any=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'read',path:'long.txt',offset:12000});expect(second).toMatchObject({returned:6000,truncated:false});const search:any=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'search',path:'',query:'TARGET'});expect(search.examined.files).toBe(8);expect(search.truncated).toBe(true);expect(search.returned).toBeLessThanOrEqual(50);await expect(queryProject(binding,null,signal(),()=>{},{gets:0,elapsedMs:60000,characters:0},{source:'local',operation:'list',path:''})).rejects.toMatchObject({code:'LIMIT'});const {client,mock}=remote();await expect(queryProject({github:{ref,commit:sha}},client,signal(),()=>{},{gets:40,elapsedMs:0,characters:0},{source:'github',operation:'list',path:''})).rejects.toMatchObject({code:'LIMIT'});expect(mock).not.toHaveBeenCalled();await expect(queryProject({github:{ref,commit:sha}},client,signal(),()=>{},{gets:0,elapsedMs:0,characters:39999},{source:'github',operation:'read',path:'README.md'})).rejects.toMatchObject({code:'LIMIT'});});
it('sanitizes missing/private-root errors and aborts remote fetch on cancellation',async()=>{const root=await fixture(),binding={local:await captureLocalRoot(root,signal())};const result=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'read',path:'missing.txt'});expect(JSON.stringify(result)).not.toContain(root);const controller=new AbortController();let fetchSignal:AbortSignal|undefined;vi.stubGlobal('fetch',vi.fn((_url,init)=>{fetchSignal=init.signal;return new Promise<Response>((_resolve,reject)=>fetchSignal!.addEventListener('abort',()=>reject(Object.assign(new Error('PRIVATE_DATA'),{name:'AbortError'})),{once:true}));}));const pending=queryProject({github:{ref,commit:sha}},new GitHub('SECRET'),controller.signal,()=>{},budget(),{source:'github',operation:'list',path:''});controller.abort();await expect(pending).rejects.toMatchObject({code:'CANCELLED'});expect(fetchSignal?.aborted).toBe(true);});
it('filters quoted JSON credential assignments',async()=>{const root=await fixture();await fs.writeFile(path.join(root,'config.json'),JSON.stringify({api_key:'A'.repeat(30)}));const result:any=await queryProject({local:await captureLocalRoot(root,signal())},null,signal(),()=>{},budget(),{source:'local',operation:'read',path:'config.json'});expect(result).toHaveProperty('error');expect(JSON.stringify(result)).not.toContain('A'.repeat(30));});
it('truncates long-name list and match output below the existing 30,000 character tool limit',async()=>{const root=await fixture();for(let i=0;i<201;i++)await fs.writeFile(path.join(root,`${i}-`+'a'.repeat(190)+'.txt'),'SAFE');const binding={local:await captureLocalRoot(root,signal())};const list:any=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'list',path:''});expect(list.entries.length).toBeLessThanOrEqual(200);expect(list.truncated).toBe(true);expect(JSON.stringify(list).length).toBeLessThan(30000);const nested='b'.repeat(200);await fs.mkdir(path.join(root,nested));await fs.writeFile(path.join(root,nested,'c'.repeat(195)+'.txt'),Array(50).fill('TARGET'+'x'.repeat(294)).join('\n'));const result:any=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'search',path:nested,query:'TARGET'});expect(result.truncated).toBe(true);expect(result.returned).toBeGreaterThan(0);expect(JSON.stringify(result).length).toBeLessThan(30000);});
it('does not return outside-only names after opendir parent swap and restore',async()=>{const root=await fixture(),outside=await fixture();await fs.mkdir(path.join(root,'src'));await fs.writeFile(path.join(outside,'OUTSIDE_PRIVATE_NAME.txt'),'SECRET');const binding={local:await captureLocalRoot(root,signal())},original=fs.opendir.bind(fs);vi.spyOn(fs,'opendir').mockImplementation(async(...args:any[])=>{await fs.rename(path.join(root,'src'),path.join(root,'saved-src'));await fs.symlink(outside,path.join(root,'src'));const dir=await(original as any)(...args);await fs.unlink(path.join(root,'src'));await fs.rename(path.join(root,'saved-src'),path.join(root,'src'));return dir;});const result:any=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'list',path:'src'});expect(JSON.stringify(result)).not.toContain('OUTSIDE_PRIVATE_NAME');expect(result.entries).toEqual([]);});
it('omits symlink discovery entries without breaking safe automatic context',async()=>{const root=await fixture(),outside=await fixture();await fs.writeFile(path.join(root,'README.md'),'SAFE_REFERENCE');await fs.symlink(outside,path.join(root,'link'));const binding={local:await captureLocalRoot(root,signal())};const result=await projectBasics(binding,null,signal(),()=>{},budget());expect(result.text).toContain('SAFE_REFERENCE');expect(result.text).not.toContain('directory: link');});

it('paginates a large UTF-8 file end to end in one request without treating a page as edit evidence',async()=>{
 const dir=await fixture(),name='README.md',b=budget(),editable=vi.fn();
 const content='x'.repeat(11999)+'😀'+'文'.repeat(140000)+'!'.repeat(23456)+'结尾';
 await fs.writeFile(path.join(dir,name),'\uFEFF'+content);
 const binding={local:await captureLocalRoot(dir,signal())};
 const basic=await projectBasics(binding,null,signal(),()=>{},b);
 expect(basic.text).toContain('README README.md (first 2,000 characters; truncated=true)');
 const hash=createHash('sha256').update(content).digest('hex');
 let offset=0;
 do{
  const page:any=await queryProject(binding,null,signal(),()=>{},b,{source:'local',operation:'read',path:name,offset},editable);
  expect(page).toMatchObject({offset,editableComplete:false,totalCharacters:content.length,hash,examined:Buffer.byteLength(content)+3});
  expect(page.text.length).toBeGreaterThan(0);
  expect(page.text.length).toBeLessThanOrEqual(12000);
  expect(page.nextOffset).toBe(offset+page.text.length);
  expect(page.text===content.slice(offset,page.nextOffset)).toBe(true);
  expect(Buffer.from(page.text).toString()===page.text).toBe(true);
  expect(page.truncated).toBe(page.nextOffset<content.length);
  offset=page.nextOffset;
 }while(offset<content.length);
 expect(offset).toBe(content.length);
 expect(editable).not.toHaveBeenCalled();
 const ending=await queryProject(binding,null,signal(),()=>{},b,{source:'local',operation:'read',path:name,offset:offset-2});
 expect(ending).toMatchObject({text:'结尾',truncated:false});
});

it('streams large local files for search, supports a concrete file and skips directly to a matching offset',async()=>{
 const dir=await fixture(),name='service.log',b=budget(),term='🚀查找记录';
 const head='x'.repeat(1048575),middle='\nline\n'+'y'.repeat(3145728);
 const body=head+term+middle+term+'尾部';
 await fs.writeFile(path.join(dir,name),body);
 const binding={local:await captureLocalRoot(dir,signal())};
 const original=fs.open.bind(fs);
 let bytes=0;
 vi.spyOn(fs,'open').mockImplementation(async(...args)=>{
  const handle=await original(...args);
  const read=handle.read.bind(handle);
  vi.spyOn(handle,'read').mockImplementation(async(...parameters:any[])=>{
   const value=await (read as any)(...parameters);
   bytes+=value.bytesRead;
   return value;
  });
  return handle;
 });
 for(const value of ['',name]){
  const result:any=await queryProject(binding,null,signal(),()=>{},b,{source:'local',operation:'search',path:value,query:term});
  expect(result).toMatchObject({returned:2,truncated:false,examined:{files:1,bytes:Buffer.byteLength(body)}});
  expect(result.matches).toMatchObject([{line:1,offset:head.length},{line:3,offset:body.lastIndexOf(term)}]);
  expect(result.matches[0].snippet).toContain(term);
  bytes=0;
  const page=await queryProject(binding,null,signal(),()=>{},b,{source:'local',operation:'read',path:name,offset:result.matches[1].offset});
  expect(page).toMatchObject({text:term+'尾部',truncated:false});
  expect(bytes).toBeLessThan(2*1024*1024);
 }
});

it('never returns a first page or earlier search hit before checking the entire file for credentials and invalid UTF-8',async()=>{
 const dir=await fixture(),name='long.txt',binding={local:await captureLocalRoot(dir,signal())};
 const head=Buffer.from('MATCH'+' '.repeat(1048566));
 for(const tail of [Buffer.from('apiKey: "'+'A'.repeat(25)+'"'),Buffer.from([0xf0,0x9f]),Buffer.from('BAD\0TEXT')]){
  await fs.writeFile(path.join(dir,name),Buffer.concat([head,tail]));
  const result=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'read',path:name});
  expect(result).toHaveProperty('error');
  expect(result).not.toHaveProperty('text');
  const search=await queryProject(binding,null,signal(),()=>{},budget(),{source:'local',operation:'search',path:'',query:'MATCH'});
  expect(search).toMatchObject({returned:0,matches:[],errors:[{path:name}]});
 }
});

it('invalidates an indexed file on replacement and does not read a credential through an old offset',async()=>{
 const dir=await fixture(),file=path.join(dir,'long.txt'),b=budget(),binding={local:await captureLocalRoot(dir,signal())};
 const command={source:'local',operation:'read',path:'long.txt'} as const;
 await fs.writeFile(file,'x'.repeat(100000));
 const result:any=await queryProject(binding,null,signal(),()=>{},b,command);
 expect(result.nextOffset).toBe(12000);
 await fs.writeFile(file+'.replacement','api_key: '+'A'.repeat(30)+'\n'+'x'.repeat(99960));
 await fs.rename(file+'.replacement',file);
 await expect(queryProject(binding,null,signal(),()=>{},b,{...command,offset:result.nextOffset})).rejects.toMatchObject({code:'CONFLICT'});
});

it('checks cancellation between chunks without invoking a native writer',async()=>{
 const dir=await fixture(),name='log.txt',controller=new AbortController();
 await fs.writeFile(path.join(dir,name),'x'.repeat(2097152));
 const binding={local:await captureLocalRoot(dir,signal())};
 const original=fs.open.bind(fs);
 vi.spyOn(fs,'open').mockImplementation(async(...args)=>{
  const handle=await original(...args);
  const read=handle.read.bind(handle);
  vi.spyOn(handle,'read').mockImplementation(async(...parameters:any[])=>{
   const value=await (read as any)(...parameters);
   controller.abort();
   return value;
  });
  return handle;
 });
 await expect(queryProject(binding,null,controller.signal,()=>{},budget(),{source:'local',operation:'read',path:name})).rejects.toMatchObject({code:'CANCELLED'});
});

it('skips only the automatic scan of a very large README and leaves it available for explicit reading',async()=>{
 const dir=await fixture(),name='README.md';
 await fs.writeFile(path.join(dir,name),'a'.repeat(9*1024*1024)+'END');
 const binding={local:await captureLocalRoot(dir,signal())},b=budget();
 const basic=await projectBasics(binding,null,signal(),()=>{},b);
 expect(basic.text).toContain('use read or search');
 const page=await queryProject(binding,null,signal(),()=>{},b,{source:'local',operation:'read',path:name,offset:9*1024*1024});
 expect(page).toMatchObject({text:'END',truncated:false});
});

it('keeps the returned page valid even if JSON escaping expands the text',async()=>{
 const dir=await fixture(),name='note.txt';
 await fs.writeFile(path.join(dir,name),'\v'.repeat(14000));
 const page:any=await queryProject({local:await captureLocalRoot(dir,signal())},null,signal(),()=>{},budget(),{source:'local',operation:'read',path:name});
 expect(page.nextOffset).toBeGreaterThan(0);
 expect(page.nextOffset).toBe(page.text.length);
 expect(JSON.stringify(page).length).toBeLessThan(30000);
});
it('does not spend the GitHub character budget on paged local reads in a mixed project',async()=>{
 const dir=await fixture(),b=budget(),{client}=remote();
 await fs.writeFile(path.join(dir,'large.txt'),'a'.repeat(60000));
 const binding={local:await captureLocalRoot(dir,signal()),github:{ref,commit:sha}};
 for(const offset of [0,12000,24000,36000]){
  await queryProject(binding,client,signal(),()=>{},b,{source:'local',operation:'read',path:'large.txt',offset});
 }
 const read=await queryProject(binding,client,signal(),()=>{},b,{source:'github',operation:'read',path:'README.md'});
 expect(read).toHaveProperty('text');
});
