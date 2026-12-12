import {expect, it} from 'vitest';
const {comparisons, sumUsage, setScenarioClock} = require('../../scripts/evaluation/cowork-tool-catalog-live.cjs');

it('pairs each frozen case and counterbalances the first arm across cases and trials', () => {
  const jobs = [...comparisons(['cal-01', 'artifact-01'], 2)];
  expect(jobs).toHaveLength(8);
  for (let i = 0; i < jobs.length; i += 2) {
    expect(jobs[i + 1]).toMatchObject({id: jobs[i].id, trial: jobs[i].trial});
    expect(new Set([jobs[i].arm, jobs[i + 1].arm])).toEqual(new Set(['baseline', 'compact']));
  }
  expect(jobs.filter((_, i) => i % 2 === 0).map(j => j.arm))
    .toEqual(['baseline', 'compact', 'compact', 'baseline']);
});

it('counts provider-reported fields across the original request and any model turns during grading', () => {
  expect(sumUsage([{inputTokens:3, outputTokens:0}, undefined, {inputTokens:7, cachedInputTokens:2}])).toEqual({
    usage:{inputTokens:10, outputTokens:0, cachedInputTokens:2},
    reportedRounds:{inputTokens:2, outputTokens:1, cachedInputTokens:1},
  });
  expect(sumUsage([undefined])).toEqual({usage:null, reportedRounds:null});
});

it('sets the business date for both Date constructors and advances with monotonic time', () => {
  const original = Date, start = Date.parse('2026-12-07T08:00:00+08:00');
  let elapsed = 100;
  const restore = setScenarioClock(start,()=>elapsed);
  try {
    expect(new Date().getTime()).toBe(start);
    elapsed += 3601;
    expect(Date.now()).toBe(start+3601);
    expect(Date()).toBe(new Date(start+3601).toString());
    expect(new Date(0).getTime()).toBe(0);
  } finally { restore(); }
  expect(Date).toBe(original);
});
