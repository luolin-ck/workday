import {it,expect,afterEach,vi} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {ComposerVault} from '../../src/main/storage/composer-vault';

const folders:string[]=[];
afterEach(async()=>{
 vi.restoreAllMocks();
 for(const root of folders.splice(0))await fs.rm(root,{recursive:true,force:true});
});
async function fixture(){
 await fs.mkdir('test-data',{recursive:true});
 const root=await fs.mkdtemp(path.resolve('test-data/composer-'));folders.push(root);
 const folder=path.join(root,'composer-private');
 const scope='new:'+randomUUID(),owner=randomUUID();
 return {
  newVault:()=>new ComposerVault(root),folder,
  file:path.join(folder,'drafts-v2.bin'),key:path.join(folder,'drafts-v2.key'),legacy:path.join(folder,'drafts.bin'),
  input:{kind:'write',scope,owner,text:'合成测试文字'}
 };
}
async function save(vault:ComposerVault,input:unknown){
 const work=vault.invoke(input);await vault.flush();return (await work).ok;
}
it('combines rapid edits, seals text outside the business database, restores and removes the final draft on send',async()=>{
 const {newVault,file,key,folder,input}=await fixture();
 const vault=newVault();
 expect(await vault.invoke({kind:'list'})).toEqual({ok:true,entries:[]});
 await expect(fs.access(folder)).rejects.toMatchObject({code:'ENOENT'});
 const rename=vi.spyOn(fs,'rename');
 const first=vault.invoke({...input,text:'第一版'}),second=vault.invoke(input);
 await vault.flush();
 expect((await first).ok&&(await second).ok).toBe(true);
 expect(rename.mock.calls.filter(([,to])=>to===file)).toHaveLength(1);
 for(const name of [file,key])expect((await fs.stat(name)).mode&0o777).toBe(0o600);
 expect((await fs.stat(folder)).mode&0o777).toBe(0o700);
 const sealed=await fs.readFile(file);
 expect(sealed.includes(input.text)).toBe(false);
 const reopened=newVault();
 expect(await reopened.invoke({kind:'list'})).toEqual({ok:true,entries:[{scope:input.scope,owner:input.owner,text:input.text}]});
 expect(await save(reopened,input)).toBe(true);
 expect(await fs.readFile(file)).not.toEqual(sealed);
 expect(await save(reopened,{...input,text:''})).toBe(true);
 await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'});
 expect(await newVault().invoke({kind:'list'})).toEqual({ok:true,entries:[]});
});
it('leaves OS-encrypted drafts intact and restores new drafts using only a per-profile local key',async()=>{
 const {newVault,input,folder,legacy,key}=await fixture();
 await fs.mkdir(folder,{mode:0o700});
 await fs.writeFile(legacy,'opaque legacy data',{mode:0o600});
 const vault=newVault();
 expect(await vault.invoke({kind:'list'})).toEqual({ok:true,entries:[]});
 expect(await save(vault,input)).toBe(true);
 expect((await fs.readFile(key)).length).toBe(32);
 expect((await newVault().invoke({kind:'list'})).entries?.[0].text).toBe(input.text);
 const other=await fixture();
 expect(await save(other.newVault(),input)).toBe(true);
 expect((await fs.readFile(key)).equals(await fs.readFile(other.key))).toBe(false);
 expect(await save(vault,{...input,text:''})).toBe(true);
 expect(await fs.readFile(legacy,'utf8')).toBe('opaque legacy data');
});
it('refuses invalid scopes, context fields and over-limit input before touching storage',async()=>{
 const {newVault,input,folder}=await fixture();
 const vault=newVault();
 for(const invalid of [{...input,scope:'../../root'},{...input,text:'x'.repeat(30001)},{...input,attachment:'secret'},{...input,owner:''}]){
  expect((await vault.invoke(invalid)).ok).toBe(false);
 }
 await expect(fs.access(folder)).rejects.toMatchObject({code:'ENOENT'});
 expect((await vault.invoke({kind:'list'})).entries).toEqual([]);
});
it.each(['missing-key','wrong-key','truncated-key','key-mode','file-mode','directory-mode','symlink-key','hardlink-key','bad-tag','broken-file'])(
 'keeps original drafts intact on %s and never falls back to plaintext',async damage=>{
 const {newVault,input,folder,file,key}=await fixture();
 const vault=newVault();
 expect(await save(vault,input)).toBe(true);
 if(damage==='missing-key')await fs.unlink(key);
 if(damage==='wrong-key')await fs.writeFile(key,randomBytes(32));
 if(damage==='truncated-key')await fs.truncate(key,10);
 if(damage==='key-mode')await fs.chmod(key,0o644);
 if(damage==='file-mode')await fs.chmod(file,0o644);
 if(damage==='directory-mode')await fs.chmod(folder,0o755);
 if(damage==='symlink-key'){await fs.rename(key,key+'.orig');await fs.symlink(key+'.orig',key);}
 if(damage==='hardlink-key')await fs.link(key,key+'.copy');
 if(damage==='bad-tag'){const bytes=await fs.readFile(file);bytes[12]^=1;await fs.writeFile(file,bytes);}
 if(damage==='broken-file')await fs.writeFile(file,'invalid');
 const original=await fs.readFile(file);
 const reopened=newVault();
 expect((await reopened.invoke({kind:'list'})).ok).toBe(false);
 expect(await save(reopened,{...input,text:'other'})).toBe(false);
 expect(await save(reopened,{...input,text:''})).toBe(false);
 if(damage==='missing-key'||damage==='wrong-key'){
  expect(await save(vault,{...input,text:'other'})).toBe(false);
  if(damage==='missing-key')await expect(fs.access(key)).rejects.toMatchObject({code:'ENOENT'});
 }
 expect((await fs.readFile(file)).equals(original)).toBe(true);
});
it('preserves a newer edit made while a disk write is in flight',async()=>{
 const {newVault,input}=await fixture();
 const vault=newVault();
 let release!:()=>void;
 const unblock=new Promise<void>(resolve=>{release=resolve;});
 const rename=fs.rename;
 const writing=vi.spyOn(fs,'rename').mockImplementationOnce(async(from,to)=>{await unblock;return rename(from,to);});
 const one=save(vault,input);
 await vi.waitFor(()=>expect(writing).toHaveBeenCalledTimes(1));
 const two=save(vault,{...input,text:'新输入'});
 release();
 expect(await Promise.all([one,two])).toEqual([true,true]);
 expect((await newVault().invoke({kind:'list'})).entries?.[0].text).toBe('新输入');
});
it('keeps edits in memory when a private key cannot be created',async()=>{
 const {newVault,input,folder,key,file}=await fixture();
 await fs.mkdir(folder,{mode:0o700});
 await fs.writeFile(key,'broken',{mode:0o600});
 const vault=newVault();
 for(const text of ['甲','乙'])expect(await save(vault,{...input,text})).toBe(false);
 expect((await vault.invoke({kind:'list'})).entries?.[0].text).toBe('乙');
 await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'});
 expect(await fs.readFile(key,'utf8')).toBe('broken');
});
it('skips key creation when sent before autosave and clears old ciphertext promptly',async()=>{
 const {newVault,input,file,key}=await fixture();
 const vault=newVault();
 const quick=vault.invoke(input),sent=vault.invoke({...input,text:''});
 await Promise.all([quick,sent]);
 await expect(fs.access(key)).rejects.toMatchObject({code:'ENOENT'});
 expect(await save(vault,input)).toBe(true);
 await fs.access(file);
 const forgotten=vault.invoke({...input,text:''});
 await vi.waitFor(async()=>await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'}),{timeout:200});
 await forgotten;
});
it('lets the window close even if a disk write cannot finish',async()=>{
 const {newVault,input}=await fixture();
 const vault=newVault();
 await vault.invoke({kind:'list'});
 let release!:()=>void;
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 vi.spyOn(fs,'rename').mockImplementationOnce(async()=>{await blocked;throw Error('disk unavailable');});
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 try{
  const pending=vault.invoke(input);
  const closing=vault.shutdown();
  await vi.advanceTimersByTimeAsync(3100);
  expect(await closing).toBe(false);
  release();
  expect((await pending).ok).toBe(false);
 }finally{vi.useRealTimers();}
});
