function installCredentialFixture(safeStorage){
 // No native helper exists in this fixture. Counters retain the common smoke
 // result shape while all system-storage access is rejected before entry.
 const state=globalThis.__credentialFixture={nativeCalls:0,credentialCalls:0,installedBeforeEntry:true};
 for(const method of ['isEncryptionAvailable','encryptString','decryptString'])safeStorage[method]=()=>{state.credentialCalls++;throw new Error('System credentials disabled in isolated fixture');};
}
// Every isolated desktop fixture replaces the asynchronous draft encryptor
// before the app entry point. The generated test key only exists in memory.
function installDraftCipherFixture(safeStorage,crypto,testKey){
 const key=testKey?Buffer.from(testKey,'hex'):crypto.randomBytes(32);
 if(key.length!==32)throw Error('Invalid test-only key length');
 safeStorage.isAsyncEncryptionAvailable=async()=>true;
 safeStorage.encryptStringAsync=async text=>{
  const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,nonce);
  const encrypted=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
  return Buffer.concat([nonce,cipher.getAuthTag(),encrypted]);
 };
 safeStorage.decryptStringAsync=async bytes=>{
  const cipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  cipher.setAuthTag(bytes.subarray(12,28));
  return {result:Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8'),shouldReEncrypt:false};
 };
}
module.exports={installCredentialFixture,installDraftCipherFixture};
