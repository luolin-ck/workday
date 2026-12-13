import {it,expect,afterEach,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {ComposerVault} from '../../src/main/storage/composer-vault';

const folders:string[]=[];
afterEach(async()=>{for(const root of folders.splice(0))await fs.rm(root,{recursive:true,force:true});});
async function fixture(){
 await fs.mkdir('test-data',{recursive:true});
 const directory=await fs.mkdtemp(path.resolve('test-data/composer-'));folders.push(directory);
 const cipher={
  isAsyncEncryptionAvailable:vi.fn(async()=>true),
  encryptStringAsync:vi.fn(async(s:string)=>Buffer.from(Buffer.from(s).toString('base64'))),
  decryptStringAsync:vi.fn(async(bytes:Buffer)=>({result:Buffer.from(bytes.toString(),'base64').toString(),shouldReEncrypt:false}))
 };
 const scope='new:'+randomUUID(),owner=randomUUID();
 const newVault=()=>new ComposerVault(directory,cipher);
 return {cipher,newVault,file:path.join(directory,'composer-private','drafts.bin'),input:{kind:'write',scope,owner,text:'合成测试文字'}};
}
it('combines rapid edits, seals text outside the business database, restores and removes the final draft on send',async()=>{
 const {cipher,newVault,file,input}=await fixture();
 const vault=newVault();
 expect(await vault.invoke({kind:'list'})).toEqual({ok:true,entries:[]});
 expect(cipher.isAsyncEncryptionAvailable).not.toHaveBeenCalled();
 const first=vault.invoke({...input,text:'第一版'}),second=vault.invoke(input);
 await vault.flush();
 expect((await first).ok&&(await second).ok).toBe(true);
 expect(cipher.encryptStringAsync).toHaveBeenCalledTimes(1);
 expect((await fs.stat(file)).mode&0o777).toBe(0o600);
 expect((await fs.stat(path.dirname(file))).mode&0o777).toBe(0o700);
 expect((await fs.readFile(file)).includes(input.text)).toBe(false);
 const reopened=newVault();
 expect(await reopened.invoke({kind:'list'})).toEqual({ok:true,entries:[{scope:input.scope,owner:input.owner,text:input.text}]});
 const sent=reopened.invoke({...input,text:''});await reopened.flush();expect((await sent).ok).toBe(true);
 await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'});
 expect(await newVault().invoke({kind:'list'})).toEqual({ok:true,entries:[]});
});
it('refuses invalid scopes, context fields and over-limit input, without asking to decrypt credentials',async()=>{
 const {cipher,newVault,input}=await fixture();
 const vault=newVault();
 for(const invalid of [{...input,scope:'../../root'},{...input,text:'x'.repeat(30001)},{...input,attachment:'secret'},{...input,owner:''}]){
  expect((await vault.invoke(invalid)).ok).toBe(false);
 }
 expect(cipher.encryptStringAsync).not.toHaveBeenCalled();
 expect((await vault.invoke({kind:'list'})).entries).toEqual([]);
});
it('returns memory-only status when encryption is unavailable and never overwrites damaged draft data',async()=>{
 const {cipher,newVault,file,input}=await fixture();
 const vault=newVault();
 cipher.isAsyncEncryptionAvailable.mockResolvedValue(false);
 const save=vault.invoke(input);await vault.flush();
 expect((await save).ok).toBe(false);
 await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'});
 cipher.isAsyncEncryptionAvailable.mockResolvedValue(true);
 await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
 await fs.writeFile(file,'broken',{mode:0o600});
 const reopened=newVault();
 expect((await reopened.invoke({kind:'list'})).ok).toBe(false);
 expect((await reopened.invoke(input)).ok).toBe(false);
 expect(await fs.readFile(file,'utf8')).toBe('broken');
});
it('preserves a newer edit made while an encryption operation is in flight',async()=>{
 const {cipher,newVault,input}=await fixture();
 const vault=newVault();
 let release!:()=>void;
 const unblock=new Promise<void>(resolve=>{release=resolve;});
 const encrypt=cipher.encryptStringAsync.getMockImplementation()!;
 cipher.encryptStringAsync.mockImplementationOnce(async text=>{await unblock;return encrypt(text);});
 const one=vault.invoke(input);
 const flushing=vault.flush();
 await vi.waitFor(()=>expect(cipher.encryptStringAsync).toHaveBeenCalledTimes(1));
 const two=vault.invoke({...input,text:'新输入'});
 const next=vault.flush();
 release();
 await Promise.all([one,two,flushing,next]);
 expect((await newVault().invoke({kind:'list'})).entries?.[0].text).toBe('新输入');
});
it('keeps typing off the critical path and stops prompting after a denied storage request',async()=>{
 const {cipher,newVault,input,file}=await fixture();
 const vault=newVault();
 cipher.isAsyncEncryptionAvailable.mockRejectedValue(new Error('Denied'));
 for(const text of ['甲','乙']){
  const saving=vault.invoke({...input,text});await vault.flush();expect((await saving).ok).toBe(false);
 }
 expect(cipher.isAsyncEncryptionAvailable).toHaveBeenCalledTimes(1);
 expect(cipher.encryptStringAsync).not.toHaveBeenCalled();
 await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'});
});
it('never treats a provider reporting a missing key as an absent draft file',async()=>{
 const {cipher,newVault,input,file}=await fixture();
 const vault=newVault();
 const save=vault.invoke(input);await vault.flush();await save;
 const original=await fs.readFile(file);
 cipher.decryptStringAsync.mockRejectedValueOnce(Object.assign(new Error('Missing key'),{code:'ENOENT'}));
 const reopened=newVault();
 expect((await reopened.invoke({kind:'list'})).ok).toBe(false);
 expect((await reopened.invoke({...input,text:'other'})).ok).toBe(false);
 expect(await fs.readFile(file)).toEqual(original);
});
it('skips encryption entirely for a draft accepted by chat or queue before the first autosave, and clears old ciphertext promptly',async()=>{
 const {cipher,newVault,input,file}=await fixture();
 const vault=newVault();
 const quick=vault.invoke(input),sent=vault.invoke({...input,text:''});
 await Promise.all([quick,sent]);
 expect(cipher.isAsyncEncryptionAvailable).not.toHaveBeenCalled();
 const active=vault.invoke(input);await vault.flush();await active;
 await fs.access(file);
 const forgotten=vault.invoke({...input,text:''});
 await vi.waitFor(async()=>await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'}),{timeout:200});
 await forgotten;
});
it('lets the window close even if a locked keychain cannot respond',async()=>{
 const {cipher,newVault,input}=await fixture();
 const vault=newVault();
 await vault.invoke({kind:'list'});
 let unlock!:(ready:boolean)=>void;
 cipher.isAsyncEncryptionAvailable.mockReturnValue(new Promise(resolve=>{unlock=resolve;}));
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 try{
  const pending=vault.invoke(input);
  const closing=vault.shutdown();
  await vi.advanceTimersByTimeAsync(3100);
  expect(await closing).toBe(false);
  unlock(false);
  expect((await pending).ok).toBe(false);
 }finally{vi.useRealTimers();}
});
