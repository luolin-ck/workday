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
  const clusterLicense = execFileSync('/usr/bin/tar', ['-xOzf',archive,
    'FluidAudio-' + revision + '/ThirdPartyLicenses/fastcluster-LICENSE.md'], {encoding:'utf8'});
  await fs.writeFile(path.join(cache,'FluidAudio-LICENSE.txt'),
    'FluidAudio 0.17.7, https://github.com/FluidInference/FluidAudio/tree/' + revision +
    '\nWorkDay includes streaming Nemotron 3 and offline speaker diarization. Modified for local models, in-memory processing, feature cleanup and abstention on missing votes. Download, file and export APIs omitted.\n\n'
    + license + '\n\n' + clusterLicense);
  // Even traits: [] makes SwiftPM fetch an unrelated TTS xcframework. Compile only
  // the two 16 kHz diarizers and their dependencies.
  const dir = path.join(cache, 'FluidAudio-local');
  await fs.mkdir(dir, {recursive:true});
  const files = ['Diarizer/Nemotron3','Diarizer/Core/DiarizerTypes.swift',
    'Diarizer/Offline','Diarizer/HungarianAssignment.swift','Shared/AudioSampleSource.swift',
    'ASR/Parakeet/SlidingWindow/TDT/Decoder/BlasIndex.swift',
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
  execFileSync('/usr/bin/tar', ['-xzf',archive,'-C',cache,'--strip-components=2',
    'FluidAudio-' + revision + '/Sources/FastClusterWrapper']);
  await prepareReview(dir);
}

// The pinned upstream module includes a model hub, disk-backed input, debug
// exports and cache purging. Do not compile those paths into the helper.
async function prepareReview(dir) {
  const offline=path.join(dir,'Diarizer/Offline');
  async function adapt(file,changes) {
    const p=path.join(offline,file);
    let body=await fs.readFile(p,'utf8');
    for(const [from,to,replacement=''] of changes){
      const a=body.indexOf(from),b=to?body.indexOf(to,a+from.length):body.length;
      if(a<0||b<0)throw new Error('Unexpected FluidAudio source: '+file);
      body=body.slice(0,a)+replacement+body.slice(b);
    }
    await fs.writeFile(p,body);
  }
  await adapt('../../Shared/AudioSampleSource.swift',[['public struct DiskBackedAudioSampleSource']]);
  await adapt('../../ASR/Parakeet/SlidingWindow/TDT/Decoder/BlasIndex.swift',[
    ['throw ASRError.', 'processingFailed(', 'throw OfflineDiarizationError.']
  ]);
  await adapt('Core/OfflineDiarizerModels.swift',[
    ['    public static func defaultModelsDirectory',null,'}\n'],
    ['    private static func loadPLDAPsi','(from directory:', '    static func loadPLDAPsi']
  ]);
  await adapt('Core/OfflineDiarizerManager.swift',[
    ['    /// Ensure offline diarizer models','    /// Runs deterministic segmentation'],
    ['        if models == nil {','        guard let models else'],
    // Release the input before wiping the caller's Float array. Keeping a
    // second Swift reference here would zero a copy instead of the samples.
    ['return PreparedDiarization(\n            audioSource: audioSource,','\n            segmentation: segmentation,',
      'return PreparedDiarization(\n            audioSource: ArrayAudioSampleSource(samples: []),'],
    ['        if let exportPath','        let publicChunkEmbeddings'],
    ['    private func purgeDiarizerRepo','    private func selectTrainingEmbeddings'],
    // Only training is quadratic. Bound its input while assigning *every*
    // window to the resulting centroids. Vary the sample within each bucket
    // so regularly alternating voices are not skipped by a fixed stride.
    ['        return selected', '\n    }\n\n    /// Turns a VBx output', `
        let limit = 2048
        guard selected.count > limit else { return selected }
        var sample = [selected[0]]
        for i in 1..<(limit - 1) {
            let lower = i * selected.count / limit
            let upper = (i + 1) * selected.count / limit
            let offset = ((i * 1597) % limit) * (upper - lower) / limit
            sample.append(selected[lower + offset])
        }
        sample.append(selected[selected.count - 1])
        return sample`],
    ['    private func exportEmbeddings',null,'}\n']
  ]);
  // No retained audio for re-embedding. A window with zero supporting votes
  // must not silently give a different person's short reply to cluster zero.
  await adapt('Utils/OfflineReconstruction.swift',[
    ['let selected = ranked.prefix(required)', '.map { $0.offset }',
      'let selected = ranked.prefix(required).filter { $0.element > 0 }']
  ]);
  await adapt('Core/OfflineDiarizerTypes.swift',[
    ['    let embedding256: [Float]\n    let rho128: [Double]', '\n}',
      '    var embedding256: [Float]\n    var rho128: [Double]']
  ]);
  await fs.copyFile(path.resolve(dir,'../../Review/MeetingVoiceReview.swift'),path.join(dir,'MeetingVoiceReview.swift'));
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
