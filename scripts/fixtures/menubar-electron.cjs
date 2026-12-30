// Keep macOS panel visibility events real in isolated Electron tests.
const assert=require('node:assert/strict');
const path=require('node:path');
const Module=require('node:module');
const playwright=process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright';
const core=path.join(path.dirname(Module.createRequire(require.resolve(playwright)).resolve('playwright-core')),'lib/coreBundle.js');
const loadJavaScript=Module._extensions['.js'];let _electron,focusOverrideRemoved=false;
// shortcut: disable Playwright's forced visibility in memory until its Electron launcher exposes noDefaults.
Module._extensions['.js']=(module,file)=>{
 if(file!==core)return loadJavaScript(module,file);
 const source=require('node:fs').readFileSync(file,'utf8'),focus='this._client.send("Emulation.setFocusEmulationEnabled", { enabled: true })';
 assert.equal(source.split(focus).length,2,'Installed Playwright focus override changed');
 focusOverrideRemoved=true;
 module._compile(source.replace(focus,'this._client.send("Emulation.setFocusEmulationEnabled", { enabled: false })'),file);
};
try{({_electron}=require(playwright));}finally{Module._extensions['.js']=loadJavaScript;}
assert.ok(focusOverrideRemoved,'Playwright bundle was not loaded through the isolated test hook');
module.exports={_electron};
