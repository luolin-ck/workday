function installCredentialFixture(safeStorage){
 // No native helper exists in this fixture. Counters retain the common smoke
 // result shape while all system-storage access is rejected before entry.
 const state=globalThis.__credentialFixture={nativeCalls:0,credentialCalls:0,installedBeforeEntry:true,methods:[]};
 const deny=method=>{
  state.credentialCalls++;
  state.methods.push(method);
  throw new Error('System credentials disabled in isolated fixture');
 };
 for(const method of ['isEncryptionAvailable','encryptString','decryptString'])safeStorage[method]=()=>deny(method);
 for(const method of ['isAsyncEncryptionAvailable','encryptStringAsync','decryptStringAsync'])safeStorage[method]=async()=>deny(method);
}
module.exports={installCredentialFixture};
