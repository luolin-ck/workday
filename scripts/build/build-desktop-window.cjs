const fs = require('node:fs/promises');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '../../native');

async function buildDesktopWindow(destination = path.join(root, 'desktop-window')) {
  const directory = path.dirname(destination);
  await fs.mkdir(directory,{recursive:true});
  const temporary = await fs.mkdtemp(path.join(directory,'.desktop-window-'));
  try {
    const output = path.join(temporary,'desktop-window');
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    execFileSync('/usr/bin/xcrun',['--sdk','macosx','swiftc','-O','-target',arch+'-apple-macosx12.0',
      path.join(root,'desktop-window.swift'),path.join(root,'desktop-picker.swift'),'-o',output],{stdio:'inherit'});
    execFileSync('/usr/bin/codesign',['--force','--sign','-',output],{stdio:'inherit'});
    await fs.rename(output,destination);
    return destination;
  } finally { await fs.rm(temporary,{recursive:true,force:true}); }
}
module.exports={buildDesktopWindow};
if(require.main===module)buildDesktopWindow().catch(error=>{console.error(error.message);process.exitCode=1;});
