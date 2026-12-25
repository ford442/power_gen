/**
 * auto-quality — src/auto-quality.ts and the PerformanceProfiler around it:
 * a slow display must not be taken for a slow GPU, nor the reverse.
 *
 * The traces come from a small display model: a frame costs `gpu` ms at full
 * quality, less with fewer pixels / particles / effects, and is shown on the
 * next refresh of a display that may itself be capped below its panel rate.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { bundleTs } from '../test-harness.mjs';

let AutoQuality, STEPS, PerformanceProfiler, canvas, budget, panel, lab;
before(async () => {
  ({ AutoQuality, RENDER_SCALE_STEPS: STEPS, PerformanceProfiler, canvas, budget, panel, lab } = await bundleTs({
    contents: `
      export * from './src/auto-quality.ts';
      export { PerformanceProfiler } from './src/performance-profiler.ts';
      export * as canvas from './src/webgpu-init/canvas.ts';
      export { getDeviceParticleBudget as budget } from './src/devices/particle-budgets.ts';
      export * as panel from './src/graphics-panel.ts';
      export * as lab from './src/config/lab-config.ts';
    `,
    sourcefile: 'auto-quality-entry.ts'
  }));
});

const EFFECTS = { high: 1, medium: 0.7, low: 0.5, critical: 0.3 };

/** Share of the cost that is pixels, particles, and tier-gated solvers. */
const FILL = { px: 0.8, particles: 0.1, solver: 0.1 };

class Rig {
  constructor({ hz = 60, capHz = hz, gpu = 4, mix = FILL, timed = false } = {}) {
    Object.assign(this, { hz, capHz, gpu, mix, timed });
    this.q = new AutoQuality();
    this.t = 0;
    this.log = [];
  }
  cost() {
    const { q, mix } = this;
    return this.gpu * (mix.px * q.scale ** 2 * EFFECTS[q.tier] + mix.particles * q.level + mix.solver * EFFECTS[q.tier]);
  }
  interval() {
    const vsync = 1000 / this.hz;
    const shown = Math.ceil(this.cost() / vsync - 1e-9) * vsync;
    return Math.max(shown, 1000 / this.capHz);
  }
  run(seconds) {
    const end = this.t + seconds * 1000;
    while (this.t < end) {
      const dt = this.interval();
      this.q.frame(dt, this.timed ? this.cost() : 0);
      this.t += dt;
      const s = `${this.q.tier}@${this.q.scale}`;
      if (this.log.at(-1)?.s !== s) this.log.push({ t: this.t, s, tier: this.q.tier });
    }
    return this;
  }
  tiers() { return [...new Set(this.log.map((e) => e.tier))]; }
  fps() { return Math.round(1000 / this.interval()); }
}

describe('capped displays with an idle GPU', () => {
  for (const timed of [false, true]) {
    for (const [name, o] of [
      ['30 Hz panel', { hz: 30 }],
      ['60 Hz panel held at 30 fps', { hz: 60, capHz: 30 }],
      ['120 Hz panel held at 30 fps', { hz: 120, capHz: 30 }],
      ['60 Hz', { hz: 60 }],
      ['120 Hz', { hz: 120 }],
      ['120 Hz panel held at 60 fps', { hz: 120, capHz: 60 }],
      ['50 Hz', { hz: 50 }]
    ]) {
      it(`${name}${timed ? ', GPU timed' : ''}: never leaves high, ends at full resolution`, () => {
        const rig = new Rig({ ...o, timed }).run(120);
        assert.deepEqual(rig.tiers(), ['high']);
        assert.equal(rig.q.scale, 1);
        assert.equal(rig.q.level, 1);
        // At most one probe (down and back), and none when GPU time is known.
        assert.ok(rig.log.length <= (timed ? 1 : 3), JSON.stringify(rig.log));
      });
    }
  }

  it('Energy Saver switching on and off mid-session costs one probe', () => {
    const rig = new Rig().run(20);
    rig.capHz = 30;
    rig.run(60);
    assert.deepEqual([rig.q.tier, rig.q.scale], ['high', 1]);
    assert.ok(Math.abs(rig.q.capMs - 1000 / 30) < 1);
    rig.capHz = 60;
    rig.run(10);
    assert.equal(rig.q.capMs, 0, 'the cap is forgotten once frames come faster');
    assert.deepEqual(rig.tiers(), ['high']);
    assert.equal(rig.log.length, 3);
  });

  it('a 20 fps remote desktop comes back to high', () => {
    const rig = new Rig({ hz: 60, capHz: 20 }).run(60);
    assert.deepEqual([rig.q.tier, rig.q.scale], ['high', 1]);
  });
});

describe('overloaded GPU', () => {
  for (const timed of [false, true]) {
    const label = timed ? ', GPU timed' : '';
    it(`60 Hz, 28 ms of fill: resolution alone gets 60 fps back${label}`, () => {
      const rig = new Rig({ gpu: 28, timed }).run(30);
      assert.equal(rig.fps(), 60);
      assert.deepEqual(rig.tiers(), ['high'], 'effects are kept');
      assert.ok(rig.q.scale < 1);
    });

    it(`120 Hz, 28 ms: settles at 60 fps or better${label}`, () => {
      const rig = new Rig({ hz: 120, gpu: 28, timed }).run(25); // between two step-up trials
      assert.ok(rig.fps() >= 60, JSON.stringify(rig.log));
      assert.deepEqual(rig.tiers(), ['high']);
    });

    it(`30 Hz display, 50 ms: back to 30 fps without giving up effects for 60${label}`, () => {
      const rig = new Rig({ hz: 30, gpu: 50, timed }).run(60);
      assert.equal(rig.fps(), 30, JSON.stringify(rig.log));
      assert.equal(rig.q.tier, 'high');
    });

    it(`60 Hz, 90 ms: effects go too${label}`, () => {
      const rig = new Rig({ gpu: 90, timed }).run(60);
      assert.equal(rig.fps(), 60);
      assert.notEqual(rig.q.tier, 'high');
      assert.equal(rig.q.scale, STEPS.at(-1), 'resolution went first');
    });
  }

  it('a solver-bound bench at 15 fps sheds the tier, although fewer pixels do nothing', () => {
    const rig = new Rig({ gpu: 60, mix: { px: 0.02, particles: 0, solver: 0.98 } }).run(60);
    assert.notEqual(rig.q.tier, 'high');
    assert.ok(rig.fps() >= 30);
  });

  it('below 5 fps (frame deltas clamped at 250 ms) it goes straight down', () => {
    const q = new AutoQuality();
    q.reset({ tier: 'low' });
    for (let i = 0; i < 200; i++) q.frame(250);
    assert.deepEqual([q.tier, q.scale], ['critical', STEPS.at(-1)]);
  });

  it('a lighter bench gets everything back', () => {
    const rig = new Rig({ gpu: 90 }).run(60);
    rig.gpu = 4;
    rig.q.newLoad();
    rig.run(60);
    assert.deepEqual([rig.q.tier, rig.q.scale], ['high', 1]);
  });

  it('degraded, then capped at 30: climbs back as far as it can', () => {
    const rig = new Rig({ gpu: 90 }).run(60);
    rig.gpu = 4;
    rig.capHz = 30;
    rig.run(120);
    assert.deepEqual([rig.q.tier, rig.q.scale], ['high', 1]);
  });
});

describe('restraint', () => {
  it('does not reallocate in a loop when a step up never holds', () => {
    const rig = new Rig({ gpu: 28 }).run(30);
    const settled = rig.log.length;
    rig.run(600);
    const perMinute = (rig.log.length - settled) / 10;
    assert.ok(perMinute <= 2, `${perMinute} changes a minute`);
  });

  it('ignores the boot frames, frames while pipelines compile, and single hitches', () => {
    const q = new AutoQuality();
    for (let i = 0; i < 14; i++) q.frame(100); // boot: 1.4 s of slow frames
    for (let i = 0; i < 40; i++) { q.settle(); q.frame(120); } // compiling
    for (let i = 0; i < 1200; i++) q.frame(i % 60 === 0 ? 180 : 1000 / 60);
    assert.deepEqual([q.tier, q.scale, q.level], ['high', 1, 1]);
    assert.equal(q.probing, false);
    assert.ok(Math.abs(q.refreshMs - 1000 / 60) < 0.01);
  });

  it('a hand-set render scale is left alone', () => {
    const rig = new Rig({ gpu: 90 });
    rig.q.reset({ dynamicScale: false });
    rig.run(60);
    assert.equal(rig.q.scale, 1);
    assert.notEqual(rig.q.tier, 'high');
  });
});

describe('PerformanceProfiler', () => {
  const make = (adapterInfo = {}) => {
    const p = new PerformanceProfiler({ features: new Set() }, {}, { adapterInfo });
    p.setQualityPreset('auto');
    return p;
  };

  it('stays at high through 60 s of steady 30 fps (was critical after 8 s)', () => {
    const p = make();
    for (let i = 0; i < 1800; i++) {
      p.recordFrame(1 / 30, 1000);
      assert.equal(p.qualityTier, 'high');
    }
    assert.equal(p.qualityLevel, 1);
    assert.equal(p.dynamicRenderScale, null);
  });

  it('fixed presets hold whatever the frame rate; ultra is only ever chosen', () => {
    const p = make();
    for (const [preset, tier] of [['ultra', 'ultra'], ['high', 'high'], ['low', 'low']]) {
      p.setQualityPreset(preset);
      for (let i = 0; i < 300; i++) p.recordFrame(0.1, 1000);
      assert.equal(p.qualityTier, tier);
      assert.equal(p.dynamicRenderScale, null);
    }
    p.setQualityPreset('auto');
    for (let i = 0; i < 3000; i++) p.recordFrame(1 / 120, 1000);
    assert.equal(p.qualityTier, 'high');
  });

  it('a software adapter starts at low; a frozen scene is not measured', () => {
    const p = make({ software: true });
    assert.equal(p.qualityTier, 'low');
    for (let i = 0; i < 2000; i++) p.recordFrame(0, 0);
    assert.equal(p.qualityTier, 'low');
  });

  it('ultra raises the particle cap', () => {
    assert.equal(budget('seg', 'ultra'), 1.5 * budget('seg', 'high'));
  });
});

describe('settings', () => {
  it('dynamic resolution overrides the default scale, not an explicit query', () => {
    assert.equal(canvas.setDynamicRenderScale(0.7), true);
    assert.equal(canvas.setDynamicRenderScale(0.7), false, 'unchanged: no resize');
    assert.equal(canvas.renderScale(), 0.7);
    assert.equal(canvas.renderScale('?renderScale=0.5'), 0.5);
    canvas.setDynamicRenderScale(null);
    assert.equal(canvas.renderScale(), 1);
  });

  it('a panel choice is remembered and replaces the URL flag', () => {
    const store = new Map();
    const saved = ['localStorage', 'location', 'history'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
    set('localStorage', {
      getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k)
    });
    set('location', new URL('http://localhost/?quality=low&mode=seg'));
    set('history', { replaceState: (_s, _t, url) => set('location', new URL(url, 'http://localhost')) });
    try {
      assert.equal(lab.labConfig().quality, 'low');
      panel.saveGraphicsSetting('quality', 'ultra');
      panel.saveGraphicsSetting('renderScale', 0.7);
      assert.equal(lab.labConfig().quality, 'ultra');
      assert.equal(lab.labConfig().renderScale, 0.7);
      assert.equal(globalThis.location.search, '?mode=seg');
      panel.saveGraphicsSetting('renderScale', null);
      assert.equal(lab.labConfigSource('renderScale'), 'default');
      globalThis.localStorage.setItem = () => { throw new Error('blocked'); };
      panel.saveGraphicsSetting('p3', true);
      assert.equal(lab.labConfig().p3, true, 'blocked storage: carried by the URL');
    } finally {
      for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
      lab.invalidateLabConfig();
    }
  });

  it('anti-aliasing choice from the two flags', () => {
    assert.equal(panel.aaChoice({ taa: true, fxaa: true }), 'taa');
    assert.equal(panel.aaChoice({ taa: false, fxaa: true }), 'msaa');
    assert.equal(panel.aaChoice({ taa: false, fxaa: false }), 'none');
  });
});
