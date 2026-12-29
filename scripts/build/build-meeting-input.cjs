const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const native = path.resolve(__dirname, '../../native');

async function buildMeetingInput(destination = path.join(native, 'meeting-input'), testing = false) {
  if (process.platform !== 'darwin') throw new Error('会议采音程序仅支持 macOS');
  const directory = path.dirname(destination);
  await fs.mkdir(directory, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(directory, '.meeting-input-'));
  try {
    const output = path.join(temporary, 'meeting-input');
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    execFileSync('/usr/bin/xcrun', ['--sdk', 'macosx', 'swiftc', '-O', '-parse-as-library',
      '-target', arch+'-apple-macosx12.0', '-module-cache-path', path.join(temporary,'modules'),
      path.join(native,'meeting-input.swift'),
      ...(testing ? ['-D', 'MEETING_INPUT_TESTING', path.join(native,'../tests/fixtures/meeting-input-fixture.swift')] : []),
      '-Xlinker','-sectcreate','-Xlinker','__TEXT','-Xlinker','__info_plist',
      '-Xlinker',path.join(native,'meeting-input-Info.plist'),'-o',output], { stdio: 'inherit' });
    execFileSync('/usr/bin/codesign',['--force','--sign','-',output],{stdio:'inherit'});
    await fs.rename(output,destination);
    return destination;
  } finally {
    await fs.rm(temporary,{recursive:true,force:true});
  }
}
module.exports={buildMeetingInput};
if (require.main===module) buildMeetingInput().catch(error=>{console.error(error.message); process.exitCode=1;});
