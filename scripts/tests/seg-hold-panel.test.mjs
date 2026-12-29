/**
 * The Magnetic hold panel (ADR-0024): what it says for a plant state, the force
 * arrows, and the drive its "just below release" button sets.
 *
 * Usage: node --test scripts/tests/seg-hold-panel.test.mjs
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bundleTs, near } from '../test-harness.mjs';

const m = await bundleTs({
  contents: [
    "export { computeSEGLayout, computeRollerPositionsXZ } from './src/seg-layout.ts';",
    "export * from './src/physics/seg-roller-plant.ts';",
    "export * from './src/physics/seg-hold.ts';",
    "export * from './src/seg-hold-panel.ts';",
    "export * from './src/seg-force-arrows.ts';",
    "export { segUpdateDynamics } from './src/devices/core/seg-update.ts';",
    "export { segOperator } from './src/seg-operator-state.ts';"
  ].join('\n'),
  sourcefile: 'seg-hold-panel-entry.ts'
});

const NAMES = ['Inner ring', 'Middle ring', 'Outer ring'];
const plant = (w = 0, polarity = 1) => Object.assign(m.createSegPlantState(), {
  segOmega: w, segSpin: [w, w, w], segPolarity: polarity
});
const read = (s) => m.holdReading(m.segRingHolds(s), NAMES);

describe('what the panel says', () => {
  it('at rest: held, and which ring would let go first at what speed', () => {
    const s = plant();
    const r = read(s);
    assert.equal(r.level, 'held');
    // All rings share one speed along the orbit, so the lowest rpm (the outer ring's) is not the first to go.
    const holds = m.segRingHolds(s);
    assert.ok(holds[0].releaseRpm > holds[2].releaseRpm && holds[0].releaseOmega < holds[2].releaseOmega);
    assert.match(r.text, new RegExp(`The inner ring lets go first, at ${holds[0].releaseRpm.toFixed(0)} rpm`));
  });
  it('past the release speed: names the rings, the force needed and the pull', () => {
    const w = m.segReleaseOmega(plant());
    assert.equal(read(plant(w * 0.99)).level, 'held');
    const r = read(plant(w * 1.01));
    assert.equal(r.level, 'released');
    assert.equal(r.title, 'Exceeds magnetic hold: inner ring');
    assert.match(r.text, /needs [\d.]+ kN .* pull with [\d.]+ kN\. Only the assumed cage/);
    assert.equal(read(plant(0.28)).title, 'Exceeds magnetic hold: every ring');
  });
  it('a roller that is back within its hold but still out on the cage is being pulled in', () => {
    const s = plant(m.segReleaseOmega(plant()) * 0.5);
    s.segOutM[2] = 1e-3;
    assert.match(read(s).text, /pulling the outer ring back in/);
  });
  it('rollers that do not turn as fast as they orbit are slipping', () => {
    const s = plant(m.segReleaseOmega(plant()) * 0.5);
    s.segSpin[0] = 0;
    assert.equal(read(s).title, 'Rollers slipping: inner ring');
  });
  it('all poles alike: the inner hold drops to under a tenth', () => {
    const [alt, same] = [m.segRingHolds(plant()), m.segRingHolds(plant(0, -1))];
    assert.ok(same[0].pullN < alt[0].pullN / 10);
    assert.match(read(plant(0, -1)).text, /inner ring lets go first/);
  });
  it('a ring that is pushed off never holds', () => {
    const holds = m.segRingHolds(plant()).map((h) => ({ ...h, releaseRpm: 0 }));
    assert.match(m.holdTableHtml(holds, NAMES), /never holds/);
  });
  it('the ledger adds up and says the efficiency gauge is not in it', () => {
    const s = plant(0.2);
    const p = m.segPowers(s, 0.5);
    assert.ok(near(p.driveW, p.storedW + p.electricalW + p.dragW + p.rollingW + p.slipW, p.driveW * 1e-12));
    const html = m.powerHtml(p);
    assert.match(html, /Drive in<\/dt><dd>[\d.]+ MW/);
    assert.match(html, /not part of this balance/);
    assert.match(m.powerHtml({ ...p, storedW: -1234, rollingW: -0.001 }), /from slowing down<\/dt><dd>−1\.23 kW.*rolling and bearings<\/dt><dd>0\.0 W/s);
  });
  it('lists the assumptions, with the gap and remanence of the preset', () => {
    const searl = m.assumptionsHtml(m.computeSEGLayout('searl'));
    assert.match(searl, /1\.48 T/);
    assert.match(searl, /fills the 3 mm/);
    assert.match(searl, /not levitation/);
    const roschin = m.assumptionsHtml(m.computeSEGLayout('roschin'));
    assert.match(roschin, /at 1 T,/);
    assert.match(roschin, /fills the 1 mm/);
  });
});

describe('the drive just below release', () => {
  for (const polarity of [1, -1]) {
    it(`settles under the release speed and holds, polarity ${polarity}`, () => {
      const s = plant(0, polarity);
      const release = m.segReleaseOmega(s);
      const drive = m.segDriveFor(0.9 * release, s.magneticFieldStrength);
      for (let i = 0; i < 60 * 60; i++) {
        m.stepSegPlant(s, 1 / 60, drive);
        assert.ok(m.segRingHolds(s).every((h) => h.status !== 'released'), `let go at step ${i}`);
      }
      assert.ok(s.segOmega > 0.6 * release && s.segOmega < 0.92 * release, `${s.segOmega / release} of release`);
    });
  }
});

describe('force arrows', () => {
  const layout = m.computeSEGLayout('searl');
  const radial = (a) => Math.hypot(a.to[0], a.to[2]) - Math.hypot(a.from[0], a.from[2]);

  it('at rest: pull and net inward on one roller per ring, no load', () => {
    const arrows = m.segForceArrows(plant(), layout, 0);
    assert.deepEqual(arrows.map((a) => a.kind), ['pull', 'net', 'pull', 'net', 'pull', 'net']);
    for (const a of arrows) assert.ok(radial(a) < 0, `${a.kind} of ring ${a.ring}`);
  });
  it('start at the drawn roller, at any phase', () => {
    for (const phase of [0, 1.7]) {
      const at = m.computeRollerPositionsXZ(phase, layout);
      for (const a of m.segForceArrows(plant(), layout, phase)) {
        const before = layout.rings.slice(0, a.ring).reduce((n, r) => n + r.count, 0);
        const k = before + m.markedRoller(layout.rings[a.ring]);
        const [x, z] = [at[2 * k], at[2 * k + 1]];
        assert.ok(near(a.from[0], x, 1e-6) && near(a.from[2], z, 1e-6), `ring ${a.ring}`);
      }
    }
  });
  it('lengths are in proportion until an arrow is cut, and the label keeps the value', () => {
    const w = m.segReleaseOmega(plant()) * 0.9;
    const [pull, load] = m.segForceArrows(plant(w), layout, 0).filter((a) => a.ring === 2);
    assert.ok(near(-radial(pull) / pull.forceN, radial(load) / load.forceN, 1e-9));
    const fast = m.segForceArrows(plant(0.28), layout, 0).filter((a) => a.kind !== 'pull');
    assert.ok(fast.every((a) => a.cut && radial(a) > 0 && a.forceN > 1e4));
    assert.ok(near(radial(fast[0]), 1.1 * 1.7 * layout.rings[0].rollerDiameterM * layout.worldScale, 1e-6));
  });
  it('labels stay in the view and off each other', () => {
    const placed = [];
    for (let i = 0; i < 6; i++) placed.push(m.placeLabel([380, 100], [420, 100 + i], 80, [400, 300], placed));
    for (const [i, a] of placed.entries()) {
      assert.ok(a.x >= 0 && a.x + a.w <= 400 && a.y >= 0);
      for (const b of placed.slice(0, i)) assert.ok(Math.abs(a.y - b.y) >= 15, `${a.y} / ${b.y}`);
    }
  });
  it('no minus sign in front of zero', () => {
    assert.equal(m.forceText(-1), '0.00 kN');
    assert.equal(m.forceText(-1234), '−1.23 kN');
  });
});

describe('the polarity switch reaches the WebGPU draw', () => {
  it('through the visualizer: the SEG instance keeps no plant state of its own', () => {
    const uploaded = [];
    const visualizer = {
      time: 0, segOmega: 0, segPhase: 0, segLayout: m.computeSEGLayout('searl'),
      get segPolarity() { return m.segOperator.segPolarity; },
      uploadSegLayoutUniforms: (polarity) => uploaded.push(polarity)
    };
    const instance = { visualizer, rollerInstances: {}, geometry: {}, physicsState: null };
    m.segUpdateDynamics(instance, {});
    m.segOperator.segPolarity = -1;
    m.segUpdateDynamics(instance, {});
    m.segOperator.segPolarity = 1;
    assert.deepEqual(uploaded, [1, -1]);
  });
});
