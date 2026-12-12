function installCredentialFixture(safeStorage){
 // No native helper exists in this fixture. Counters retain the common smoke
 // result shape while all system-storage access is rejected before entry.
 const state=globalThis.__credentialFixture={nativeCalls:0,credentialCalls:0,installedBeforeEntry:true};
 for(const method of ['isEncryptionAvailable','encryptString','decryptString'])safeStorage[method]=()=>{state.credentialCalls++;throw new Error('System credentials disabled in isolated fixture');};
}
module.exports={installCredentialFixture};
