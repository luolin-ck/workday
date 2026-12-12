'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const projectRoot = path.resolve(__dirname, '../..');
const projectionTest = 'tests/tooling/cowork-tool-catalog-ab.test.ts';

function auditPair(protocol, baseline, compact) {
  const a = JSON.parse(baseline);
  const b = JSON.parse(compact);
  const aSystem = protocol === 'responses' ? a : a.messages[0];
  const bSystem = protocol === 'responses' ? b : b.messages[0];
  const key = protocol === 'responses' ? 'instructions' : 'content';
  const definitions = (a.tools ?? []).map(tool => tool.function ?? tool);
  // Descriptions may span multiple lines. Match their whole literal text, only within the catalog.
  let expected = aSystem[key];
  for (const tool of definitions) {
    const label = new RegExp('^- ' + tool.name + ' \\[(read|draft|artifact|external)\\]: ', 'm').exec(expected);
    assert.ok(label, `Missing catalog label for ${tool.name}`);
    const from = label.index + label[0].length;
    assert.equal(expected.slice(from, from + tool.description.length), tool.description);
    expected = expected.slice(0, from - 2) + expected.slice(from + tool.description.length);
  }
  assert.equal(bSystem[key], expected, 'Only the repeated native descriptions may be removed');
  aSystem[key] = expected;
  assert.deepEqual(b, a, 'Native schemas, tool order, user input, host policy and transport options must match');
  const baselineBytes = Buffer.byteLength(baseline);
  const compactBytes = Buffer.byteLength(compact);
  return {baselineBytes, compactBytes, savedBytes:baselineBytes - compactBytes};
}

function matchedAnchor(ref, suites) {
  const suite = suites.find(suite => suite.name.endsWith('/' + ref.file));
  const matches = suite?.assertionResults.filter(test => test.fullName.includes(ref.name)) ?? [];
  assert.equal(matches.length, 1, `${ref.file}: expected one test matching "${ref.name}", got ${matches.length}`);
  assert.equal(matches[0].status, 'passed', `${ref.file}: ${ref.name} did not pass`);
  return matches[0].fullName;
}

function vitest(args, env, report, keepFailures = false) {
  const cli = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
  const call = spawnSync(process.execPath, [cli, 'run', '--maxWorkers=2', ...args, '--reporter=json', '--outputFile', report], {
    cwd:projectRoot, env:{...process.env, ...env}, encoding:'utf8', maxBuffer:16 * 1024 * 1024
  });
  if (call.error) throw call.error;
  const result = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) : undefined;
  if (!result || (call.status !== 0 && !keepFailures)) {
    const failures = result?.testResults.flatMap(suite => [
      suite.message, ...suite.assertionResults.flatMap(test => test.failureMessages ?? [])
    ]).filter(Boolean) ?? [];
    throw new Error([call.stderr, call.stdout, ...failures].filter(Boolean).join('\n'));
  }
  return result;
}

function main() {
  const cohort = require('./cowork-tool-catalog-cases.json');
  assert.ok(cohort.synthetic && cohort.version === 1);
  assert.equal(cohort.cases.length, 24);
  assert.equal(new Set(cohort.cases.map(c => c.id)).size, 24);
  assert.equal(Object.keys(cohort.groups).length, 6);
  for (const group of Object.keys(cohort.groups)) assert.equal(cohort.cases.filter(c => c.group === group).length, 4);
  const files = [...new Set(cohort.cases.map(c => c.regression.file))];
  const names = [...new Set(cohort.cases.map(c => c.regression.name))];
  const pattern = names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'workday-catalog-eval-'));
  try {
    const wireFile = path.join(temp, 'wire.json');
    vitest([projectionTest], {WORKDAY_CATALOG_WIRE_REPORT:wireFile, WORKDAY_DATA_DIR:temp}, path.join(temp, 'projection.json'));
    const pairs = JSON.parse(fs.readFileSync(wireFile, 'utf8'));
    assert.equal(pairs.length, 2 * cohort.cases.length);
    const regressions = {};
    for (const [arm, value] of [['A','0'], ['B','1']]) {
      const result = vitest([...files, '-t', pattern], {WORKDAY_COMPACT_TOOL_CATALOG:value, WORKDAY_DATA_DIR:temp}, path.join(temp, arm + '.json'), true);
      regressions[arm] = cohort.cases.map(c => {
        const ref = c.regression;
        try {
          return {id:c.id, file:ref.file, status:'passed', test:matchedAnchor(ref, result.testResults)};
        } catch (error) {
          const suite = result.testResults.find(s => s.name.endsWith('/' + ref.file));
          const test = suite?.assertionResults.find(t => t.fullName.includes(ref.name));
          return {id:c.id, file:ref.file, status:'failed', test:ref.name, detail:test?.failureMessages?.[0] || suite?.message || error.message};
        }
      });
      if (!result.success || regressions[arm].some(r => r.status === 'failed')) process.exitCode = 1;
    }
    const bytes = Object.fromEntries(['responses','chat-completions'].map(protocol => {
      const rows = pairs.filter(r => r.protocol === protocol);
      const sum = key => rows.reduce((n, row) => n + row[key], 0);
      return [protocol, {requests:rows.filter(r => r.baselineBytes > 0).length, noDispatch:rows.filter(r => r.baselineBytes === 0).length,
        baselineBytes:sum('baselineBytes'), compactBytes:sum('compactBytes'), savedBytes:sum('savedBytes')}];
    }));
    console.log(JSON.stringify({mode:'offline', frozenAt:cohort.frozenAt, samples:cohort.cases.length,
      scope:'Synthetic post-bootstrap request projections and existing host regression anchors. No live model or end-to-end task-quality scores.',
      bytes, pairs, regressions}, null, 2));
  } finally {
    fs.rmSync(temp, {recursive:true, force:true});
  }
}

module.exports = {auditPair, matchedAnchor};
if (require.main === module) main();
