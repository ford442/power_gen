/**
 * benchmark — the arithmetic behind the Run benchmark button (docs/PERFORMANCE.md): statistics,
 * tier recommendation, the JSON format, floors from a file, and the fixed session clock.
 * The run itself is e2e/benchmark.spec.js.
 *
 * Usage: node --test scripts/tests/benchmark.test.mjs
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as lib from '../../src/benchmark/benchmark-report.js';
import * as perfLib from '../lib/perf-lib.mjs';
import { addFloors } from '../perf.mjs';
import { bundleTs } from '../test-harness.mjs';

const row = (tier, view, medianMs, extra = {}) => ({
  tier, view, frames: 120, fps: Math.round(10000 / medianMs) / 10, medianMs, p95Ms: medianMs, p99Ms: medianMs * 1.5,
  maxMs: medianMs * 2, longFrames: 0, width: 1920, height: 1080, cpuMs: 2, gpuMs: null, gpuSamples: 0, passes: {}, ...extra
});
const report = (results, extra = {}) => ({
  format: 'seg-benchmark', version: 1, when: '2026-12-29T10:00:00.000Z', build: { sha: 'abc123', builtAt: null },
  renderer: 'webgpu', adapter: { vendor: 'intel', architecture: 'xe-lpg', software: false },
  canvas: { cssWidth: 1920, cssHeight: 1080, dpr: 1 },
  run: { seed: 1, stepS: 1 / 60, seconds: 2, settleSeconds: 1, gpuTiming: false },
  results, recommended: { tier: 'high', reason: 'All measured views hold 60 FPS.' }, ...extra
});

describe('statistics', () => {
  it('test:perf and the app share one implementation', () => {
    for (const name of ['frameStats', 'median', 'percentile', 'proposeFloors']) assert.equal(perfLib[name], lib[name]);
  });
  it('the median ignores a hitch, the 1 % low shows it', () => {
    const stamps = Array.from({ length: 100 }, (_, i) => i * 10);
    const s = lib.frameStats([...stamps, stamps.at(-1) + 110]);
    assert.equal(s.medianMs, 10);
    assert.equal(s.p99Ms, 11); // 1 % of the way from 10 to 110 ms
    assert.equal(s.maxMs, 110);
  });
  it('passMedians takes each pass over the frames that ran it', () => {
    assert.deepEqual(lib.passMedians([{ scene: 4 }, { scene: 6, ssr: 1 }, { scene: 5, ssr: 3 }]), { scene: 5, ssr: 2 });
    assert.deepEqual(lib.passMedians([]), {});
    assert.equal(lib.medianMs([]), null);
  });
  it('topPasses averages over the timed views of a tier', () => {
    const timed = (view, passes) => row('high', view, 16, { gpuMs: 5, gpuSamples: 9, passes });
    const top = lib.topPasses([
      timed('overview', { scene: 4, bloom: 1 }), timed('seg', { scene: 2, ssr: 5, bloom: 1, taa: 0.5 }),
      row('high', 'mhd', 16), row('low', 'seg', 16, { gpuSamples: 9, passes: { scene: 99 } })
    ], 'high');
    assert.deepEqual(top, [{ pass: 'scene', ms: 3 }, { pass: 'ssr', ms: 2.5 }, { pass: 'bloom', ms: 1 }]);
  });
});

describe('recommendTier', () => {
  it('the highest tier with every view on time', () => {
    const r = lib.recommendTier([row('low', 'seg', 16.7), row('high', 'seg', 16.7), row('ultra', 'overview', 16.7), row('ultra', 'seg', 25)]);
    assert.equal(r.tier, 'high');
    assert.match(r.reason, /60 FPS/);
  });
  it('a fast display asks for 60 FPS, not its own rate', () => {
    assert.equal(lib.recommendTier([row('low', 'seg', 6.9), row('ultra', 'seg', 15)]).tier, 'ultra');
  });
  it('a 30 Hz display is a cap, not a slow GPU', () => {
    const r = lib.recommendTier([row('low', 'seg', 33.3), row('high', 'seg', 33.3), row('ultra', 'seg', 50)]);
    assert.equal(r.tier, 'high');
    assert.match(r.reason, /30 FPS/);
  });
  it('a GPU with no headroom is late even when vsync hides it', () => {
    assert.equal(lib.recommendTier([row('high', 'seg', 16.7, { gpuMs: 8 }), row('ultra', 'seg', 16.7, { gpuMs: 15.5 })]).tier, 'high');
  });
  it('nothing holds: the lightest tier, and it says so', () => {
    const r = lib.recommendTier([row('low', 'seg', 60), row('high', 'seg', 90)]);
    assert.equal(r.tier, 'low');
    assert.match(r.reason, /No measured tier holds 60 FPS.*late: seg/);
  });
  it('a renderer without tiers gets no recommendation', () => {
    assert.equal(lib.recommendTier([row('default', 'seg', 16)]).tier, null);
  });
});

describe('the JSON format', () => {
  it('a report survives JSON and has no problems', () => {
    const r = report([row('high', 'overview', 16.7), row('high', 'seg', 16.7)]);
    assert.deepEqual(lib.benchmarkProblems(JSON.parse(JSON.stringify(r))), []);
  });
  it('names what is wrong', () => {
    const ok = [row('high', 'seg', 16)];
    const cases = [
      [null, /not a benchmark file/], [{}, /not a benchmark file/], [report(ok, { version: 2 }), /version 2, expected 1/],
      [report([], {}), /results are empty/], [report([...ok, ...ok]), /high seg is listed twice/],
      [report([row('high', 'seg', 16, { fps: '60' })]), /not a number or null/],
      [report([row('high', 'seg', 16, { passes: { scene: null } })]), /passes are not numbers/],
      [report([row('high', 'seg', 16, { width: 0 })]), /no render resolution/], [report([null]), /results\[0\]/],
      [report(ok, { adapter: { vendor: 'x' } }), /adapter is not/], [report(ok, { when: 'soon' }), /when is not a date/],
      [report(ok, { run: null, canvas: null, build: null, recommended: null }), /canvas size is missing/]
    ];
    for (const [input, want] of cases) assert.match(lib.benchmarkProblems(input).join('; '), want);
  });
});

describe('floors from a report', () => {
  it('80 % of the high tier, keyed by vendor and architecture, with their source', () => {
    const all = { profiles: { local: 1 }, floors: { 'intel xe-lpg': { seg: 10, mhd: 33 }, other: { seg: 5 } } };
    const added = addFloors(all, report([row('low', 'seg', 10), row('high', 'overview', 16.7), row('high', 'seg', 25)]));
    assert.equal(added.adapter, 'intel xe-lpg');
    assert.deepEqual(all.floors, { 'intel xe-lpg': { overview: 47, seg: 32, mhd: 33 }, other: { seg: 5 } });
    assert.deepEqual(all.floorSources['intel xe-lpg'], { build: 'abc123', when: '2026-12-29T10:00:00.000Z', tier: 'high', width: 1920, height: 1080 });
    assert.deepEqual(all.profiles, { local: 1 });
  });
  it('refuses what cannot state a floor for a real GPU', () => {
    const ok = [row('high', 'seg', 16)];
    assert.throws(() => lib.floorsFromReport(report(ok, { renderer: 'webgl2', adapter: null })), /WebGPU benchmark/);
    assert.throws(() => lib.floorsFromReport(report(ok, { adapter: { vendor: 'google', architecture: 'swiftshader', software: true } })), /real GPU/);
    assert.throws(() => lib.floorsFromReport(report(ok, { adapter: { vendor: '', architecture: '', software: false } })), /did not name/);
    assert.throws(() => lib.floorsFromReport(report([row('low', 'seg', 16)])), /"high" tier/);
    assert.throws(() => lib.floorsFromReport({}), /unusable benchmark/);
  });
});

describe('fixed session clock', () => {
  it('every running frame advances one step, whatever it took; pause still holds', async () => {
    const { SessionClock } = await bundleTs('src/session/session-clock.ts');
    const clock = new SessionClock();
    clock.setRate(0.5);
    clock.setFixedStep(1 / 60);
    assert.deepEqual([clock.frame(0.004), clock.frame(0.25)], [1 / 60, 1 / 60]);
    clock.setPaused(true);
    assert.equal(clock.frame(0.1), 0);
    clock.setPaused(false);
    clock.setFixedStep(null);
    assert.equal(clock.frame(0.1), 0.05);
  });
});
