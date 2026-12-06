/**
 * edge-cases — the cases of #281 that need no browser. The browser halves
 * (a lazy chunk answering 404, a failed WASM fetch, a blocked localStorage in
 * a real page, rapid bench switching, rotation, context loss) are
 * e2e/edge-cases.preview.js; docs/PERFORMANCE.md → Edge cases lists both.
 *
 *   1. A tab backgrounded for 10 minutes: the first frame back must not step
 *      the plant by the whole absence (SimRateController / clampFrameDelta).
 *   2. Numeric URL flags out of range: every numeric LabConfig field, hostile
 *      values, always a finite number inside its range, never a throw.
 *   3. localStorage blocked or full: reading falls back to the defaults,
 *      writing is swallowed, nothing throws.
 *   4. Resize / rotation bursts: one canvas rebuild at a time, the last size
 *      wins, a failure is reported, not dropped.
 *
 * Usage: node --test scripts/tests/edge-cases.test.mjs
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { bundleTs } from '../test-harness.mjs';

let sim;
let cfg;
let sync;
before(async () => {
  sim = await bundleTs({ contents: "export * from './src/sim-rate-controller.ts';" });
  cfg = await bundleTs({
    contents: `
export * from './src/config/lab-config.ts';
export { LAB_CONFIG_FIELDS } from './generated/lab-config.ts';
`
  });
  sync = await bundleTs({ contents: "export { requestCanvasSync } from './src/visualizer/canvas-sync.ts';" });
});

describe('1. a tab backgrounded for 10 minutes', () => {
  const TEN_MIN = 600;
  const total = (steps) => steps.reduce((a, b) => a + b, 0);

  it('clampFrameDelta: 600 s → the cap; negative, NaN and ±Infinity → 0 or the cap, never a jump', () => {
    assert.equal(sim.clampFrameDelta(TEN_MIN), sim.MAX_FRAME_DT);
    assert.equal(sim.clampFrameDelta(-5), 0, 'a clock that stepped back');
    assert.equal(sim.clampFrameDelta(Number.NaN), 0);
    assert.equal(sim.clampFrameDelta(Infinity), 0, 'not a finite gap: skip the frame');
    assert.equal(sim.clampFrameDelta(0.016), 0.016, 'a normal frame is untouched');
  });
  it('the cap is a quarter second: small enough that the plant resumes where it was', () => {
    assert.ok(sim.MAX_FRAME_DT > 0.05 && sim.MAX_FRAME_DT <= 0.25, String(sim.MAX_FRAME_DT));
  });
  it('1× speed: the first frame after 10 minutes steps ≤ the cap, not 600 s', () => {
    const c = new sim.SimRateController();
    const steps = c.tick(TEN_MIN, 1);
    assert.ok(total(steps) <= sim.MAX_FRAME_DT + 1e-12, `plant stepped ${total(steps)} s`);
  });
  it('the very first frame (its previous time is 0) cannot carry the page-load time either', () => {
    const c = new sim.SimRateController();
    assert.ok(total(c.tick(4.2, 1)) <= sim.MAX_FRAME_DT + 1e-12);
  });
  it('3× speed steps the capped frame × 3; 5× and 20× are bounded by the substep budget, and the accumulator does not bank the absence', () => {
    for (const speed of [3, 5, 20]) {
      const c = new sim.SimRateController();
      const first = total(c.tick(TEN_MIN, speed));
      const bound = speed <= 3 ? sim.MAX_FRAME_DT * speed : c.FIXED_DT * c.MAX_SUBSTEPS;
      assert.ok(first <= bound + 1e-9, `${speed}×: ${first} s in one frame (bound ${bound})`);
      const next = total(c.tick(0.016, speed));
      assert.ok(next <= c.FIXED_DT * c.MAX_SUBSTEPS + 1e-9, `${speed}×: the frame after is also bounded (${next} s)`);
    }
  });
  it('normal frames at 60 fps are not slowed: the sim keeps up with the wall clock', () => {
    const c = new sim.SimRateController();
    let wall = 0;
    let simulated = 0;
    for (let i = 0; i < 600; i++) { wall += 1 / 60; simulated += total(c.tick(1 / 60, 1)); }
    assert.ok(Math.abs(simulated - wall) < 1e-9, `${simulated} vs ${wall}`);
  });
  it('a hung frame (300 ms) runs the sim slow rather than jumping 300 ms', () => {
    const c = new sim.SimRateController();
    assert.equal(total(c.tick(0.3, 1)), sim.MAX_FRAME_DT);
  });
});

describe('2. numeric URL flags out of range', () => {
  const HOSTILE = ['-1e9', '1e9', 'NaN', 'Infinity', '-Infinity', '', 'abc', '1e999', '-1e999', '0x10', '1e-999', '  5  ', '%00', '5;DROP', '9'.repeat(400), '-0', '0.5.5', '١٢'];
  const numeric = () => cfg.LAB_CONFIG_FIELDS.filter((f) => (f.type === 'number' || f.type === 'int') && f.url?.length);

  it('there are numeric flags to test (the generated spec was not emptied)', () => {
    assert.ok(numeric().length >= 3, numeric().map((f) => f.key).join(', '));
  });
  for (const key of ['seed', 'renderScale', 'mockParamError']) {
    it(`?${key}= is still a numeric flag with a range`, () => {
      const f = cfg.LAB_CONFIG_FIELDS.find((x) => x.key === key);
      assert.ok(f && f.min !== undefined && f.max !== undefined, JSON.stringify(f));
    });
  }
  it('every hostile value gives a finite number inside the field\'s range — or the default', () => {
    for (const f of numeric()) {
      const alias = f.url[0];
      for (const raw of HOSTILE) {
        let got;
        assert.doesNotThrow(() => { got = cfg.labConfigFor(`?${alias}=${encodeURIComponent(raw)}`).config[f.key]; }, `?${alias}=${raw}`);
        // An unusable value is *absent*: the field falls back to its default (`null` when it has none, like the seed).
        if (got === null && f.default == null) continue;
        assert.ok(typeof got === 'number' && Number.isFinite(got), `?${alias}=${JSON.stringify(raw)} → ${got}`);
        assert.ok(got >= f.min && got <= f.max, `?${alias}=${JSON.stringify(raw)} → ${got} outside [${f.min}, ${f.max}]`);
        if (f.type === 'int') assert.ok(Number.isInteger(got), `?${alias}=${JSON.stringify(raw)} → ${got} is not an integer`);
      }
    }
  });
  it('a value past the top of the range is clamped to the edge; one the field forbids outright (≤ exclusiveMin) is ignored', () => {
    const f = cfg.LAB_CONFIG_FIELDS.find((x) => x.key === 'renderScale');
    assert.equal(cfg.labConfigFor('?renderScale=99').config.renderScale, f.max);
    assert.equal(cfg.labConfigFor('?renderScale=0.01').config.renderScale, f.min, 'above exclusiveMin but under min: clamped up');
    assert.equal(cfg.labConfigFor('?renderScale=-99').config.renderScale, f.default, 'a non-positive scale is invalid, not "the smallest scale"');
    assert.equal(cfg.labConfigFor('?mockParamError=9').config.mockParamError, 0.5, 'clamped to the field max');
    assert.equal(cfg.labConfigFor('?mockParamError=-1').config.mockParamError, 0, 'clamped to the field min');
  });
  it('duplicate and repeated flags resolve to one value', () => {
    const v = cfg.labConfigFor('?renderScale=0.6&renderScale=abc&renderScale=9').config.renderScale;
    assert.ok(Number.isFinite(v) && v >= 0.5 && v <= 1, String(v));
  });
});

describe('3. localStorage blocked or full', () => {
  const saved = { storage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage') };
  const set = (value) => Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: typeof value === 'function' ? value : () => value });
  after(() => {
    if (saved.storage) Object.defineProperty(globalThis, 'localStorage', saved.storage);
    else delete globalThis.localStorage;
  });

  const blocked = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
  const full = { getItem: () => null, removeItem() {}, setItem() { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); } };
  const garbage = { getItem: () => '\u0000{{{not json', setItem() {}, removeItem() {} };

  it('blocked storage (the property getter throws, as in a sandboxed iframe): defaults, no throw', () => {
    set(blocked);
    assert.equal(cfg.pageStorage(), null);
    let c;
    assert.doesNotThrow(() => { c = cfg.labConfigFor().config; });
    assert.equal(c.renderScale, 1);
  });
  it('full storage: writing is swallowed and the choice lasts the session', () => {
    set(full);
    assert.doesNotThrow(() => cfg.persistLabConfig('renderer', 'webgl2'));
    assert.doesNotThrow(() => cfg.persistLabConfig('offline', false));
  });
  it('garbage in storage is ignored: the default wins', () => {
    set(garbage);
    let c;
    assert.doesNotThrow(() => { c = cfg.labConfigFor().config; });
    assert.equal(c.renderer, 'webgpu');
  });
  it('no storage at all (a worker, an old embed): defaults, no throw', () => {
    delete globalThis.localStorage;
    assert.doesNotThrow(() => cfg.labConfigFor());
    assert.doesNotThrow(() => cfg.persistLabConfig('renderer', 'webgl2'));
  });
});

describe('4. resize / rotation bursts', () => {
  const tick = () => new Promise((r) => setImmediate(r));
  const makeHost = (work = async () => {}) => {
    const h = { calls: 0, concurrent: 0, maxConcurrent: 0, async _syncCanvasSize() {
      h.calls++;
      h.concurrent++;
      h.maxConcurrent = Math.max(h.maxConcurrent, h.concurrent);
      try { await work(h); } finally { h.concurrent--; }
    } };
    return h;
  };

  it('50 events in a burst: never two rebuilds at once, and it ends on a run that began after the last event', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const host = makeHost(() => gate);
    for (let i = 0; i < 50; i++) sync.requestCanvasSync(host);
    assert.equal(host.calls, 1, 'the first event starts one run');
    release();
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(host.calls, 2, 'events during the run schedule exactly one more, on the final size');
    assert.equal(host.maxConcurrent, 1);
  });
  it('separate events with time between them each run', async () => {
    const host = makeHost();
    sync.requestCanvasSync(host);
    for (let i = 0; i < 3; i++) await tick();
    sync.requestCanvasSync(host);
    for (let i = 0; i < 3; i++) await tick();
    assert.equal(host.calls, 2);
  });
  it('a failing rebuild is reported (boundary) and does not wedge later resizes', async () => {
    const reported = [];
    globalThis.window = { segErrorBoundary: { report: (kind, err) => reported.push([kind, err.message]) } };
    const origError = console.error;
    console.error = () => {};
    try {
      let fail = true;
      const host = makeHost(() => { if (fail) throw new Error('depth texture lost'); });
      sync.requestCanvasSync(host);
      for (let i = 0; i < 5; i++) await tick();
      assert.deepEqual(reported, [['error', 'depth texture lost']]);
      fail = false;
      sync.requestCanvasSync(host);
      for (let i = 0; i < 5; i++) await tick();
      assert.equal(host.calls, 2, 'the next resize still runs');
    } finally {
      console.error = origError;
      delete globalThis.window;
    }
  });
  it('two hosts do not share state', async () => {
    const a = makeHost();
    const b = makeHost();
    sync.requestCanvasSync(a);
    sync.requestCanvasSync(b);
    for (let i = 0; i < 3; i++) await tick();
    assert.deepEqual([a.calls, b.calls], [1, 1]);
  });
});
