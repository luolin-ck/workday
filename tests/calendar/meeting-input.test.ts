import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

describe.skipIf(process.platform !== 'darwin')('meeting microphone pipe with synthetic samples only', () => {
  let directory = '', binary = '';
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'workday-input-'));
    const { buildMeetingInput } = createRequire(import.meta.url)('../../scripts/build/build-meeting-input.cjs');
    binary = await buildMeetingInput(path.join(directory, 'fixture'), true);
  }, 120000);

  afterAll(async () => { if (directory) await rm(directory, {recursive:true,force:true}); });

  function run(mode:string, eof=false) {
    return new Promise<{code:number|null, pcm:Buffer, events:unknown[]}>((resolve, reject) => {
      const child = spawn(binary, [mode], { cwd:directory, stdio:'pipe' });
      let pcm = Buffer.alloc(0), events = '', stopped = false;
      const timer = setTimeout(() => { child.kill(); reject(new Error('helper did not stop')); }, 4500);
      child.on('error', reject);
      child.stderr.on('data', data => events += data);
      child.stdout.on('data', data => {
        pcm = Buffer.concat([pcm, data]);
        if (!stopped && pcm.length >= 3100) {
          stopped = true;
          if (eof) child.stdin.end();
          else child.stdin.write('stop\n');
        }
      });
      child.on('close', code => {
        clearTimeout(timer);
        resolve({code, pcm, events:events.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))});
      });
    });
  }

  it.each(['mono','stereo','quiet','separateIds','unitStarting','negotiated'])('converts %s to 16 kHz s16le, honors stop and EOF', async mode => {
    const result = await run(mode, mode==='stereo');
    expect(result.code).toBe(0);
    expect(result.events).toEqual([{type:'ready', device:'Synthetic'}]);
    expect(result.pcm.length).toBeGreaterThanOrEqual(3100);
    expect(result.pcm.length).toBeLessThanOrEqual(3202);
    let peak = 0;
    for (let i=0;i<result.pcm.length;i+=2) peak=Math.max(peak,Math.abs(result.pcm.readInt16LE(i)));
    if (mode==='quiet') expect(peak).toBeLessThan(4);
    else expect(peak).toBeGreaterThan(5000);
    expect(await readdir(directory)).toEqual(['fixture']);
  });

  it.each(['changedDefault','changedUnit'])('stops before forwarding a sample from a new %s', async mode => {
    const result = await run(mode);
    expect(result.code).toBe(1);
    expect(result.events).toEqual([{type:'ready',device:'Synthetic'},{type:'error',code:'deviceChanged'}]);
    expect(result.pcm.length).toBeGreaterThanOrEqual(1500);
    expect(result.pcm.length).toBeLessThanOrEqual(1602);
  });

  it.each([['lost','deviceChanged'],['missing','unavailable'],['stalled','stalled']])('stops on %s input before emitting PCM', async (mode,code) => {
    const result = await run(mode);
    expect(result.code).toBe(1);
    expect(result.pcm.length).toBe(0);
    expect(result.events).toEqual([{type:'error',code}]);
  }, 8000);
});
