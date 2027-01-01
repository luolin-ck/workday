const fs = require('node:fs/promises');
const {execFileSync} = require('node:child_process');
const {createReadStream, createWriteStream} = require('node:fs');
const {Readable} = require('node:stream');
const os = require('node:os');
const path = require('node:path');
const {pipeline} = require('node:stream/promises');
const {createGzip} = require('node:zlib');

// V1 is a gzip stream: a 4-byte BE plan length, JSON, then each changed
// file's bytes in plan order. No paths are interpreted by an archive tool.
async function writeDelta(previous, target, app, output) {
  const hashes = new Map(previous.filter(entry=>entry.kind==='file').map(entry=>[entry.path,entry.sha256]));
  const plan = target.map(entry=>{
    if (entry.kind!=='file') return entry;
    const {sha256,...file} = entry;
    return {...file,copy:hashes.get(file.path)===sha256};
  });
  async function* payload() {
    const header = Buffer.from(JSON.stringify(plan));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    yield length;
    yield header;
    for (const entry of plan) {
      if (entry.kind==='file' && !entry.copy) yield* createReadStream(path.join(app,entry.path));
    }
  }
  await pipeline(payload(),createGzip(),createWriteStream(output,{flags:'wx',mode:0o600}));
}

// package-update has already checked the new certificate and identifiers.
// Also ask macOS whether the new capture clients satisfy the old grant identities.
function verifyCaptureContinuity(before, after, pin, codesign=(...args)=>
  execFileSync('/usr/bin/codesign',args,{encoding:'utf8',stdio:'pipe'})) {
  if (!pin) return;
  for (const name of ['', 'desktop-window', 'cua-driver', 'meeting-input']) {
    const file = app => name ? path.join(app,'Contents/Resources/app/native',name) : app;
    const previous = codesign('--display','-r-',file(before)).trim();
    // Permit migration from ad hoc or Developer ID only at the app level.
    if (!name && /^(?:# )?designated => (?:cdhash |identifier "[\w.-]+" and anchor apple )/.test(previous)) return;
    const match = /^designated => (identifier "[\w.-]+" and certificate (?:root|leaf|0) = H"[\da-f]{40}")$/i.exec(previous);
    if (!match) throw Error('上一版缺少固定签名要求：'+(name||'WorkDay'));
    codesign('--verify','--strict','-R='+match[1],file(after));
  }
}

async function packageDelta(root, previousZip, previousManifest) {
  const {readRelease, readDelta, newer} = require('../../dist/main/updates/client.js');
  const {unpack, stageDelta} = require('../../dist/main/updates/install.js');
  const {bundleTree, treeDigest, fileHash} = require('../../dist/main/updates/delta.js');
  const arch = process.arch;
  const {version} = JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
  const release = path.join(root,'release');
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-delta-')));
  const local = directory => async url => {
    const file = path.join(directory,path.basename(new URL(url).pathname));
    return new Response(Readable.toWeb(createReadStream(file)));
  };

  async function checked(zip, manifest, folder) {
    const info = await readRelease(arch,local(path.dirname(manifest)));
    if (path.basename(manifest)!=='WorkDay-mac-'+arch+'.json' ||
        path.basename(zip)!=='WorkDay-'+info.version+'-mac-'+arch+'.zip' ||
        (await fs.stat(zip)).size!==info.size || await fileHash(zip)!==info.sha256)
      throw Error('完整包文件名、大小或校验值与清单不符');
    const directory = path.join(temp,folder);
    await fs.mkdir(directory);
    const app = await unpack(zip,directory,info);
    return {info,app,tree:await bundleTree(app)};
  }

  try {
    const stem = 'WorkDay-'+version+'-mac-'+arch;
    const fullManifest = 'WorkDay-mac-'+arch+'.json';
    const before = await checked(previousZip,previousManifest,'previous');
    const after = await checked(path.join(release,stem+'.zip'),path.join(release,fullManifest),'target');
    if (after.info.version!==version || !newer(version,before.info.version)) throw Error('增量包版本顺序错误');
    verifyCaptureContinuity(before.app,after.app,process.env.WORKDAY_MAC_SELF_SIGN_SHA256);

    const patch = stem+'.delta.gz';
    const metadata = 'WorkDay-mac-'+arch+'.delta.json';
    const archive = path.join(temp,patch);
    await writeDelta(before.tree,after.tree,after.app,archive);
    const manifest = {
      format:1, from:before.info.version, version, arch, fullSha256:after.info.sha256,
      treeSha256:treeDigest(after.tree), size:(await fs.stat(archive)).size, sha256:await fileHash(archive),
    };
    await fs.writeFile(path.join(temp,metadata),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});

    // Exercise the shipped reader, download verification, reconstruction and
    // macOS signature checks before either file can be picked up by Actions.
    const request = local(temp);
    const parsed = await readDelta(after.info,request);
    await stageDelta(before.app,temp,after.info,parsed,request,()=>{});
    await fs.copyFile(archive,path.join(release,patch),fs.constants.COPYFILE_EXCL);
    try {
      await fs.copyFile(path.join(temp,metadata),path.join(release,metadata),fs.constants.COPYFILE_EXCL);
    } catch (error) {
      await fs.unlink(path.join(release,patch));
      throw error;
    }
    console.log('增量更新验证通过',manifest.from,'→',version,arch,manifest.size,'/',after.info.size);
  } finally {
    await fs.rm(temp,{recursive:true,force:true});
  }
}

module.exports = {writeDelta, packageDelta, verifyCaptureContinuity};
if (require.main===module) {
  const [zip,manifest] = process.argv.slice(2);
  if (process.argv.length!==4 || !path.isAbsolute(zip) || !path.isAbsolute(manifest))
    throw Error('请指定上一正式版的完整 ZIP 和清单绝对路径');
  packageDelta(path.resolve(__dirname,'../..'),zip,manifest)
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
