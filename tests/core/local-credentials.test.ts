import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Credentials} from '../../src/main/storage/credentials';
const directories:string[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const dir of directories.splice(0))await fs.rm(dir,{recursive:true,force:true});});
async function fixture(legacy:Record<string,string>={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wd-local-credentials-'));directories.push(dir);
 const file=path.join(dir,'credentials.json');
 if(Object.keys(legacy).length)await fs.writeFile(file,JSON.stringify(Object.fromEntries(Object.entries(legacy).map(([k,v])=>[k,Buffer.from(v).toString('base64')]))),{mode:0o600});
 const crypto={isEncryptionAvailable:vi.fn(()=>true),encryptString:vi.fn(()=>{throw Error('OS encryption must not run');}),decryptString:vi.fn((v:Buffer)=>v.toString())};
 const credentials=new Credentials(file,crypto);await credentials.init();
 return {dir,file,crypto,c:credentials as Credentials&{status(id:string):string;migrationStatus():{pending:number};importLegacy():Promise<{imported:number;pending:number}>;replaceWithRollback<T>(id:string,secret:string|undefined,commit:()=>Promise<T>):Promise<T>},local:path.join(dir,'credentials-private/credentials-v1.json'),key:path.join(dir,'credentials-private/master-key'),recovery:path.join(dir,'credentials-private/rollback.json')};
}
it('saves concurrently and survives restart without calling OS storage; files are private and authenticated',async()=>{
 const f=await fixture(),unicode=String.fromCodePoint(0x5bc6).repeat(4096);await Promise.all([f.c.set('a','SYNTHETIC_A'),f.c.set('b','SYNTHETIC_B'),f.c.set('utf8',unicode)]);
 expect(f.c.get('a')).toBe('SYNTHETIC_A');const reopened=new Credentials(f.file,f.crypto);await reopened.init();expect(reopened.get('b')).toBe('SYNTHETIC_B');expect(reopened.get('utf8')).toBe(unicode);
 expect(f.crypto.encryptString).not.toHaveBeenCalled();expect(f.crypto.decryptString).not.toHaveBeenCalled();expect(f.crypto.isEncryptionAvailable).not.toHaveBeenCalled();
 expect((await fs.stat(path.dirname(f.local))).mode&0o777).toBe(0o700);for(const file of [f.local,f.key])expect((await fs.stat(file)).mode&0o777).toBe(0o600);
 expect(await fs.readFile(f.local,'utf8')).not.toContain('SYNTHETIC_');expect((await fs.readFile(f.key)).length).toBe(32);
});
it('loads old records as pending without probing or decrypting them on ordinary reads',async()=>{
 const f=await fixture({old:'SYNTHETIC_OLD'});expect(f.c.configured('old')).toBe(true);expect(f.c.status('old')).toBe('legacy');expect(f.c.migrationStatus()).toEqual({pending:1});
 expect(()=>f.c.get('old')).toThrow(/导入|迁移/);expect(f.crypto.isEncryptionAvailable).not.toHaveBeenCalled();expect(f.crypto.decryptString).not.toHaveBeenCalled();
});
it('imports only still-pending IDs once per flight; replacements and deletions never return',async()=>{
 const f=await fixture({a:'SYNTHETIC_OLD_A',b:'SYNTHETIC_OLD_B',c:'SYNTHETIC_OLD_C'}),original=await fs.readFile(f.file);
 await f.c.set('a','SYNTHETIC_NEW');await f.c.remove('b');const results=await Promise.all([f.c.importLegacy(),f.c.importLegacy()]);
 expect(results).toEqual([{imported:1,pending:0},{imported:1,pending:0}]);expect(f.crypto.decryptString).toHaveBeenCalledTimes(1);expect(f.c.get('a')).toBe('SYNTHETIC_NEW');expect(f.c.get('b')).toBe('');expect(f.c.get('c')).toBe('SYNTHETIC_OLD_C');expect(await fs.readFile(f.file)).toEqual(original);
 const reopened=new Credentials(f.file,f.crypto) as typeof f.c;await reopened.init();expect(reopened.migrationStatus()).toEqual({pending:0});expect(reopened.get('b')).toBe('');expect((await reopened.importLegacy()).imported).toBe(0);
});
it('cancellation halfway through import commits nothing and does not retry on reads or restart',async()=>{
 const f=await fixture({a:'SYNTHETIC_A',b:'SYNTHETIC_B'});await f.c.set('local','SYNTHETIC_LOCAL');const before=await fs.readFile(f.local);
 f.crypto.decryptString.mockImplementationOnce(v=>v.toString()).mockImplementationOnce(()=>{throw Error('cancelled SECRET_MUST_NOT_ESCAPE');});
 await expect(f.c.importLegacy()).rejects.toThrow(/未导入|取消|失败/);expect(await fs.readFile(f.local)).toEqual(before);expect(f.c.get('local')).toBe('SYNTHETIC_LOCAL');
 for(let n=0;n<2;n++)expect(()=>f.c.get('a')).toThrow();const reopened=new Credentials(f.file,f.crypto) as typeof f.c;await reopened.init();expect(reopened.migrationStatus()).toEqual({pending:2});expect(f.crypto.decryptString).toHaveBeenCalledTimes(2);
});
it('opaque transactions restore legacy records and serialize later failures without erasing earlier success',async()=>{
 const f=await fixture({old:'SYNTHETIC_OLD'});await expect(f.c.replaceWithRollback('old','replacement',async()=>{throw Error('business commit failed');})).rejects.toThrow('business commit failed');expect(f.c.status('old')).toBe('legacy');expect(f.crypto.decryptString).not.toHaveBeenCalled();
 const first=f.c.replaceWithRollback('old','FIRST',async()=>true),second=f.c.replaceWithRollback('old','SECOND',async()=>{throw Error('later failed');});
 expect(await Promise.allSettled([first,second])).toMatchObject([{status:'fulfilled'},{status:'rejected'}]);expect(f.c.get('old')).toBe('FIRST');expect((await f.c.importLegacy()).imported).toBe(0);
});
it('failed persistence keeps previous bytes and memory',async()=>{
 const f=await fixture();await f.c.set('a','FIRST');const before=await fs.readFile(f.local),rename=fs.rename;
 vi.spyOn(fs,'rename').mockImplementation(async(from,to)=>{if(String(to)===f.local)throw Error('synthetic disk failure');return rename(from,to);});
 await expect(f.c.set('a','SECOND')).rejects.toThrow();expect(f.c.get('a')).toBe('FIRST');expect(await fs.readFile(f.local)).toEqual(before);
});
it('failed rollback retains a private opaque recovery record and fails closed',async()=>{
 const f=await fixture();await f.c.set('a','FIRST');const rename=fs.rename;let writes=0;
 vi.spyOn(fs,'rename').mockImplementation(async(from,to)=>{if(String(to)===f.local&&++writes===2)throw Error('synthetic rollback failure');return rename(from,to);});
 await expect(f.c.replaceWithRollback('a','SECOND',async()=>{throw Error('business failed');})).rejects.toThrow(/恢复|回滚/);
 expect((await fs.stat(f.recovery)).mode&0o777).toBe(0o600);expect(await fs.readFile(f.recovery,'utf8')).not.toMatch(/FIRST|SECOND/);expect(()=>f.c.get('a')).toThrow();
 await expect(new Credentials(f.file,f.crypto).init()).rejects.toThrow(/恢复|回滚|事务/);
});
it.each(['missing-key','bad-key-mode','bad-store-mode','bad-tag','symlink-key','malformed-json'] as const)('rejects %s without overwriting persisted credentials',async kind=>{
 const f=await fixture();await f.c.set('a','SYNTHETIC_A');const before=await fs.readFile(f.local);
 if(kind==='missing-key')await fs.rm(f.key);if(kind==='bad-key-mode')await fs.chmod(f.key,0o644);if(kind==='bad-store-mode')await fs.chmod(f.local,0o644);
 if(kind==='bad-tag'){const value=JSON.parse(before.toString());value.values.a=value.values.a.slice(0,-4)+'AAAA';await fs.writeFile(f.local,JSON.stringify(value));}
 if(kind==='symlink-key'){await fs.rename(f.key,f.key+'.original');await fs.symlink(f.key+'.original',f.key);}
 if(kind==='malformed-json')await fs.writeFile(f.local,'{malformed');
 const damaged=await fs.readFile(f.local);await expect(new Credentials(f.file,f.crypto).init()).rejects.toThrow();expect(await fs.readFile(f.local)).toEqual(damaged);expect(f.crypto.decryptString).not.toHaveBeenCalled();
});
