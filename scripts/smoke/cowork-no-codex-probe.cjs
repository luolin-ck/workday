// Required at the matched Electron app-entry breakpoint, before application imports.
const childProcess = require('node:child_process');
const path = require('node:path');
const probe = globalThis.__coworkNoCodex = { installed: true, launches: [], blocked: [] };
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const original = childProcess[name];
  childProcess[name] = function (...args) {
    const command = String(args[0] ?? '');
    const text = [command, ...(Array.isArray(args[1]) ? args[1] : [])].join(' ');
    if (command === process.env.WORKDAY_CODEX_CLI || /(?:^|[\s/\\"'])codex(?:\.exe)?(?=$|[\s"'])/i.test(text)) {
      probe.blocked.push({ method: name, executable: path.basename(command) });
      throw new Error('Codex process forbidden in WorkDay API E2E');
    }
    probe.launches.push({ method: name, executable: path.basename(command) });
    return original.apply(this, args);
  };
}
