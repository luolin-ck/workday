const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const {createHash} = require('node:crypto');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {validateStage,developerRequirement,validateSigningMode,verifySelfSigned} = require('./package-mac.cjs');
const {readReleaseNotes} = require('./check-release-notes.cjs');

function assetName(tag, version, arch) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version) || tag !== 'v' + version) {
    throw new Error('发布标签应为 vX.Y.Z，且必须与 package.json 版本一致');
  }
  if (arch !== 'arm64' && arch !== 'x64') throw new Error('不支持的 macOS 架构');
  return `WorkDay-${version}-mac-${arch}.zip`;
}

async function verifyBundle(app, version, team, pin) {
  const contents = path.join(app, 'Contents');
  const read = key => execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, path.join(contents, 'Info.plist')], {encoding:'utf8'}).trim();
  const pkg = JSON.parse(await fs.readFile(path.join(contents, 'Resources/app/package.json'), 'utf8'));
  if (read('CFBundleIdentifier') !== 'local.workday.desktop' || read('CFBundleExecutable') !== 'Electron' ||
      read('CFBundleShortVersionString') !== version || read('CFBundleVersion') !== version || pkg.version !== version) {
    throw new Error('WorkDay 应用标识或版本不匹配');
  }
  execFileSync('/usr/bin/lipo', [path.join(contents, 'MacOS/Electron'), '-verify_arch', process.arch === 'arm64' ? 'arm64' : 'x86_64']);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {stdio:'pipe'});
  if (team) execFileSync('/usr/bin/codesign', ['--verify','--strict',developerRequirement(team,'local.workday.desktop'),app], {stdio:'pipe'});
  if (pin) await verifySelfSigned(app,pin);
}

async function writeManifest(archive, version, notes) {
  const digest = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(archive)) {
    digest.update(chunk);
    size += chunk.length;
  }
  const manifest = {version, arch: process.arch, sha256: digest.digest('hex'), size, notes};
  const file = path.join(path.dirname(archive), 'WorkDay-mac-' + process.arch + '.json');
  await fs.writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
  return file;
}

async function packageUpdate(root, tag, source, team, pin) {
  validateSigningMode(team,pin);
  if (process.platform !== 'darwin') throw new Error('更新包仅支持在 macOS 上构建');
  const {version} = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const name = assetName(tag, version, process.arch);
  const notes = await readReleaseNotes(root, version);
  if (!source) throw new Error('请指定 release 中的 stage 应用绝对路径');
  const stage = validateStage(root, source);
  if (await fs.realpath(stage) !== stage) throw new Error('stage 路径不能包含符号链接');
  await verifyBundle(stage, version, team, pin);

  // Give the archived bundle its final name without renaming or overwriting any installed app.
  const release = path.dirname(stage);
  const work = await fs.mkdtemp(path.join(release, '.workday-update-'));
  const app = path.join(work, 'WorkDay.app');
  const archive = path.join(work, name);
  const restored = path.join(work, 'restored');
  const dest = path.join(release, name);
  const omitMetadata = ['--norsrc', '--noextattr', '--noacl'];
  try {
    execFileSync('/usr/bin/ditto', [...omitMetadata, stage, app]);
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', ...omitMetadata, app, archive]);
    execFileSync('/usr/bin/ditto', ['-x', '-k', archive, restored]);
    const entries = await fs.readdir(restored);
    if (entries.length !== 1 || entries[0] !== 'WorkDay.app') throw new Error('更新包根目录必须仅包含 WorkDay.app');
    await verifyBundle(path.join(restored, 'WorkDay.app'), version, team, pin);
    const manifest = await writeManifest(archive, version, notes);
    // Publish only the checked bytes, refusing to overwrite an existing release of the same version.
    await fs.link(archive, dest);
    try {
      await fs.rename(manifest, path.join(release, path.basename(manifest)));
    } catch (error) {
      await fs.unlink(dest);
      throw error;
    }
    return dest;
  } finally {
    await fs.rm(work, {recursive:true, force:true});
  }
}

module.exports = {assetName, packageUpdate};
if (require.main === module) {
  const [tag, source] = process.argv.slice(2);
  packageUpdate(path.resolve(__dirname, '../..'), tag, source, process.env.WORKDAY_MAC_TEAM_ID, process.env.WORKDAY_MAC_SELF_SIGN_SHA256)
    .then(file => console.log('更新包和版本清单校验通过', file))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
