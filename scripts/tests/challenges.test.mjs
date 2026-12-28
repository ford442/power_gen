/**
 * Challenge mode: every shipped challenge is solvable, and its starting
 * values do not already solve it — judged headless, on the plants the app runs.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { ROOT, bundleTs } from '../test-harness.mjs';
import { loadSimCoreFromDisk } from '../lib/sim-core-shim.mjs';

const C = await bundleTs({
  contents: `
    export { CHALLENGES } from './src/challenges/catalog';
    export * from './src/challenges/define';
    export { validateExperiment } from './src/experiments/validate';
    export { runExperimentSync } from './src/experiments/offline';
    export { SEGSim } from './src/wasm/sim';
    export * from './src/challenges/progress';
    export { resolveLabConfig, sanitizeFields } from './src/config/lab-config';
    export { encodeShareHash, decodeShareHash } from './src/config/share-link';
  `,
  sourcefile: 'challenges-harness.ts'
});

/** One known solution each. Kept here, not in the shipped files. */
const SOLUTIONS = {
  'sled-current-limit': { supply: 0.6, field: 1.2 },
  'transformer-12v': { drive: 0.87, capacitors: 0.0022 },
  'scooter-loop-charge': { throttle: 0.7, generator: 1 },
  'drop-tube-half-metre': { sigma: 20 },
  'pulse-coil-throw': { charge: 33 },
  'peltier-cold-budget': { current: 0.35 }
};

let wasmMod;
before(async () => {
  wasmMod = await loadSimCoreFromDisk(join(ROOT, 'src/wasm/sim-core'));
});

function attempt(def, values, wasm) {
  const v = C.validateExperiment(C.buildExperiment(def, values));
  const cpp = wasm ? C.SEGSim.fromModule(wasmMod) : null;
  try {
    const run = C.runExperimentSync(v, { cpp, cppModule: wasm ? wasmMod : null, circuitModule: wasmMod, startedAt: 'test' });
    return C.judgeRun(def, run);
  } finally {
    cpp?.dispose();
  }
}

const why = (verdict) => verdict.conditions.map((c) => `${c.label}: ${JSON.stringify(c.measured)} ${c.pass ? 'ok' : 'FAIL'}`).join('; ');

describe('shipped challenges', () => {
  it('there are at least five, with unique ids, and each has a known solution here', () => {
    const ids = C.CHALLENGES.map((c) => c.id);
    assert.ok(ids.length >= 5);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(Object.keys(SOLUTIONS).sort(), [...ids].sort());
  });

  for (const def of C.CHALLENGES) {
    // A wired circuit has only the C++ solver; every other bench runs on both.
    for (const wasm of def.config.circuit ? [true] : [false, true]) {
      const backend = wasm ? 'wasm' : 'js';
      it(`${def.id} (${backend}): the starting values do not pass`, () => {
        const verdict = attempt(def, C.startValues(def), wasm);
        assert.equal(verdict.passed, false, why(verdict));
        assert.equal(verdict.score, null);
      });
      it(`${def.id} (${backend}): the known solution passes`, () => {
        const verdict = attempt(def, SOLUTIONS[def.id], wasm);
        assert.equal(verdict.passed, true, why(verdict));
        assert.ok(Number.isFinite(verdict.measured), 'the predicted quantity was measured');
        if (def.score) assert.ok(Number.isFinite(verdict.score), 'score');
      });
    }
  }
});

describe('challenge rules', () => {
  it('values are clamped and snapped to what a control can take', () => {
    const def = C.CHALLENGES.find((c) => c.id === 'transformer-12v');
    const [drive, caps] = def.controls;
    assert.equal(C.snapValue(drive, 9), 1);
    assert.equal(C.snapValue(drive, -1), 0.5);
    assert.equal(C.snapValue(drive, 0.8712), 0.87);
    assert.equal(C.snapValue(drive, 'x'), drive.start);
    assert.equal(C.snapValue(caps, 0.002), 0.0022);
  });

  it('a run that stopped early does not pass, even with every condition met so far', () => {
    const def = C.CHALLENGES.find((c) => c.id === 'drop-tube-half-metre');
    const table = { columns: ['t', 'dropTubeTerminalVMps', 'dropTubeVMps'], rows: [[0, 0.5, 0], [1, 0.5, 0.4]] };
    assert.ok(C.liveConditions(def, table).every((c) => c.pass && !c.pending));
    assert.equal(C.judgeRun(def, table).passed, false);
  });

  it('a condition with no sample yet is pending, not failed data', () => {
    const def = C.CHALLENGES[0];
    const states = C.liveConditions(def, { columns: ['t', ...def.record], rows: [] });
    assert.ok(states.every((c) => c.pending && !c.pass));
  });

  it('a best score is kept in the direction the challenge asks for', () => {
    const lower = C.CHALLENGES.find((c) => c.score?.better === 'lower');
    const higher = C.CHALLENGES.find((c) => c.score?.better === 'higher');
    assert.ok(C.isBetterScore(lower, 1, 2) && !C.isBetterScore(lower, 2, 1));
    assert.ok(C.isBetterScore(higher, 2, 1) && !C.isBetterScore(higher, 1, 2));
    assert.ok(C.isBetterScore(higher, 0, null));
  });
});

describe('progress and links', () => {
  it('a solved challenge is listed once, with the best score in the right direction', () => {
    const lower = C.CHALLENGES.find((c) => c.score?.better === 'lower');
    const unscored = C.CHALLENGES.find((c) => !c.score);
    let list = C.withCompletion([], lower, 12);
    list = C.withCompletion(list, unscored, null);
    list = C.withCompletion(list, lower, 15);
    assert.deepEqual(list, [`${lower.id}=12`, unscored.id]);
    list = C.withCompletion(list, lower, 9.5);
    assert.equal(C.parseProgress(list).get(lower.id), 9.5);
    assert.equal(C.parseProgress(list).get(unscored.id), null);
    assert.deepEqual([...C.parseProgress(['', '=3', 'a=x'])], [['a', null]], 'junk is dropped');
  });

  it('progress is a stored list field that no link or URL can set', () => {
    const fromUrl = C.resolveLabConfig({ search: '?challengesDone=sled-current-limit', hashFields: { challengesDone: ['x'] } });
    assert.deepEqual(fromUrl.config.challengesDone, []);
    const storage = { getItem: (k) => (k === 'seg-challenges-done' ? 'a=1,b' : null), setItem() {}, removeItem() {} };
    assert.deepEqual(C.resolveLabConfig({ storage }).config.challengesDone, ['a=1', 'b']);
  });

  it('every challenge round-trips through ?challenge= and a #lab2= link', async () => {
    for (const c of C.CHALLENGES) {
      assert.equal(C.resolveLabConfig({ search: `?challenge=${c.id}` }).config.challenge, c.id);
      const fields = C.sanitizeFields(await C.decodeShareHash(await C.encodeShareHash({ challenge: c.id, mode: c.config.mode })), true);
      assert.deepEqual(fields, { challenge: c.id, mode: c.config.mode });
    }
    assert.equal(C.resolveLabConfig({ search: '?challenge=../etc' }).config.challenge, null);
  });
});
