const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

// FluidAudio 0.17.7. Avoid cloning the entire git history in clean builds.
const revision = '503b4bd1bbf7220882de39fe8ae6716aae4132da';
const checksum = 'ec24c699c47e3c86e145dbed733a32ab69de64dfb4b2ead61794464946411d93';
async function prepareSources(cache) {
  await fs.mkdir(cache, {recursive:true});
  const archive = path.join(cache, revision + '.tar.gz');
  if (!await fs.stat(archive).catch(() => null)) {
    const url = 'https://codeload.github.com/FluidInference/FluidAudio/tar.gz/' + revision;
    execFileSync('/usr/bin/curl', ['--fail','--silent','--show-error','--retry','2','--max-time','120',
      '--output',archive + '.part',url], {stdio:'inherit'});
    await fs.rename(archive + '.part', archive);
  }
  if (createHash('sha256').update(await fs.readFile(archive)).digest('hex') !== checksum) {
    throw new Error('FluidAudio 源码校验失败，请清理 .build-local 后重试');
  }
  const license = execFileSync('/usr/bin/tar', ['-xOzf',archive,'FluidAudio-' + revision + '/LICENSE'], {encoding:'utf8'});
  await fs.writeFile(path.join(cache,'FluidAudio-LICENSE.txt'),
    'FluidAudio 0.17.7, https://github.com/FluidInference/FluidAudio/tree/' + revision +
    '\nWorkDay includes the streaming Nemotron 3 diarizer. Nemotron3Models.swift was modified to use local file names and omit download and caching APIs.\n\n' + license);
  // Even traits: [] makes SwiftPM fetch an unrelated TTS xcframework. Compile only
  // the 16 kHz streaming diarizer and the shared types it actually needs.
  const dir = path.join(cache, 'FluidAudio-local');
  await fs.mkdir(dir, {recursive:true});
  const files = ['Diarizer/Nemotron3','Diarizer/Core/DiarizerTypes.swift',
    'Shared/ANEMemoryOptimizer.swift','Shared/ANEMemoryUtils.swift','Shared/AppLogger.swift','Shared/AudioMelSpectrogram.swift'];
  execFileSync('/usr/bin/tar', ['-xzf',archive,'-C',dir,'--strip-components=3',
    ...files.map(file => 'FluidAudio-' + revision + '/Sources/FluidAudio/' + file)]);

  // Exclude the hub download/cache APIs entirely, including their network dependencies.
  const models = path.join(dir, 'Diarizer/Nemotron3/Nemotron3Models.swift');
  const source = await fs.readFile(models, 'utf8');
  const start = source.indexOf('    /// Download the preset');
  const end = source.indexOf('    private static func load(', start);
  if (start < 0 || end < 0) throw new Error('FluidAudio 本机加载接口已变更');
  const local = (source.slice(0,start) + source.slice(end))
    .replace('ModelNames.Nemotron3.silenceEmbeddingFile','"learnable_sil_emb.bin"')
    .replace('ModelNames.Nemotron3.preEncodeProjectionFile','"pre_encode_proj_t.bin"');
  await fs.writeFile(models, local);
}

async function buildMeetingSpeakers(destination = path.resolve(__dirname, '../../native/meeting-speakers')) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return null;
  const dir = path.resolve(__dirname, '../../native/meeting-speakers-swift');
  const cache = path.join(dir, '.build-local');
  await prepareSources(cache);
  const options = ['build', '--package-path', dir, '--scratch-path', path.join(cache, 'swift-local'), '-c', 'release'];
  execFileSync('/usr/bin/swift', [...options, '--product', 'meeting-speakers'], {stdio:'inherit'});
  const bin = execFileSync('/usr/bin/swift', [...options, '--show-bin-path'], {encoding:'utf8'}).trim();
  await fs.copyFile(path.join(bin, 'meeting-speakers'), destination);
  await fs.chmod(destination, 0o755);
  return destination;
}
module.exports = {buildMeetingSpeakers};
if (require.main === module) buildMeetingSpeakers().catch(error => {console.error(error.message);process.exitCode=1;});
