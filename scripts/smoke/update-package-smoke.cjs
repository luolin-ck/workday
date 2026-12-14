// Feed the real macOS ZIP through the desktop download and unpack pipeline.
// No running installation, network connection, or personal data is needed.
const {readRelease,download}=require('../../dist/main/updates/client.js');
const {unpack}=require('../../dist/main/updates/install.js');
const {readReleaseNotes}=require('../release/check-release-notes.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createReadStream}=require('node:fs');
const {Readable}=require('node:stream');
const os=require('node:os');
const path=require('node:path');
async function main(){
  const temp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-update-check-')));
  try {
    const fromDisk=async url=>{
      const name=path.basename(new URL(url).pathname);
      const stream=createReadStream(path.resolve(__dirname,'../../release',name));
      return new Response(Readable.toWeb(stream));
    };
    const release=await readRelease(process.arch,fromDisk);
    assert.equal(release.version,require('../../package.json').version);
    const notes=await readReleaseNotes(path.resolve(__dirname,'../..'),release.version);
    assert.equal(release.notes,notes.trim(),'更新清单与本版说明不一致');
    const archive=path.join(temp,'update.zip');
    let last=0;
    await download(release,archive,fromDisk,percent=>{assert.ok(percent>last);last=percent;});
    assert.equal(last,100);
    const app=await unpack(archive,temp,release);
    assert.equal(app,path.join(temp,'WorkDay.app'));
    await fs.access(path.join(app,'Contents/Resources/app/dist/main/updates/swap.js'));
    assert.deepEqual(await fs.readFile(path.join(app,'Contents/Resources/app/dist/main/comfy/macos-arm64.lock')),
      await fs.readFile(path.resolve(__dirname,'../../src/main/comfy/macos-arm64.lock')),'ComfyUI 安装清单缺失或内容不一致');
    console.log(JSON.stringify({version:release.version,arch:release.arch,bytes:release.size,sha256:release.sha256,verified:true}));
  } finally { await fs.rm(temp,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
