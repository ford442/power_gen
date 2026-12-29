/**
 * One SEG rotor plant, in C++ and TypeScript (#306).
 *
 * The drive / drag law lives twice — src/physics/seg-roller-plant.ts and
 * cpp/src/plant/seg_rotor.cpp — and `test:golden` compares the native build
 * after one second. Here: the shipped WASM, the whole spin-up, what a drive of
 * zero may do, and that the C++ plant holds no speed of its own.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { bundleTs, ROOT } from '../test-harness.mjs';
import { loadSimCoreFromDisk } from '../lib/sim-core-shim.mjs';

const relDiff = (a, b) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), Number.MIN_VALUE);

const m = await bundleTs({
  contents: `
    export * from './src/physics/seg-roller-plant.ts';
    export { createDevicePhysicsState } from './src/renderers/shared/device-physics.ts';
    export { SEGOperatorState } from './src/seg-operator-state.ts';
    export { SEGSim } from './src/wasm/sim.ts';
    export { savePlantState, loadPlantState } from './src/wasm/plant-state-io.ts';
    export { DEVICE_STATE_LAYOUT, PLANT_STATE_LAYOUT_HASH } from './generated/device-state.ts';
    export { SEG_DRIVE } from './generated/physics-constants.ts';
  `,
  sourcefile: 'seg-plant-entry.ts'
});

const DT = 1 / 60;
const seg = (over = {}) => Object.assign(m.createDevicePhysicsState('seg'), over);
let mod;
let sim;
before(async () => {
  mod = await loadSimCoreFromDisk(join(ROOT, 'src/wasm/sim-core'));
  sim = m.SEGSim.fromModule(mod);
  sim.setMode(0);
});
after(() => sim?.dispose?.());

const plants = {
  js: (s, dt, drive) => m.stepSegPlant(s, dt, drive),
  wasm: (s, dt, drive) => assert.ok(sim.stepSeg(s, dt, drive), 'the shipped WASM has no SEG state view')
};

describe('the state that crosses to C++', () => {
  it('SEG_STATE_KEYS is the catalog state block, in order', () => {
    const fields = m.DEVICE_STATE_LAYOUT.seg.fields.filter((f) => f.cpp && !f.cpp.startsWith('@'));
    assert.deepEqual(m.SEG_STATE_KEYS.slice(0, -1), fields.slice(0, -1).map((f) => f.key));
    assert.equal(fields.length, m.SEG_STATE_KEYS.length, 'the last float is the C++ phase, which has no key');
  });
});

for (const [name, step] of Object.entries(plants)) {
  describe(`${name} plant`, () => {
    it('spins up from rest, to the speed the law balances at', () => {
      const s = seg();
      let last = 0;
      for (let i = 0; i < 60 * 30; i++) {
        step(s, DT, 0.5);
        assert.ok(s.segOmega >= last - 1e-6, `slowed at frame ${i}`);
        last = s.segOmega;
      }
      const balance = m.segDragFactor(s.segOmega) * s.segOmega;
      assert.ok(relDiff(balance, 0.5 * m.segFieldGain(0.5)) < 1e-4, `drag ${balance}`);
    });

    it('never gains speed at drive 0, from any starting speed', () => {
      for (const w0 of [0, 1e-3, 0.05, 0.281, 0.6, 1, 3, 50]) {
        const s = seg({ segOmega: w0, magneticFieldStrength: 1 });
        let last = s.segOmega;
        for (let i = 0; i < 600; i++) {
          step(s, i % 7 === 0 ? 0.05 : DT, 0);
          assert.ok(s.segOmega <= last && s.segOmega >= 0, `from ${w0}: ${last} → ${s.segOmega}`);
          last = s.segOmega;
        }
        // Eddy drag saturates, so the absurd start is still coasting after 10 s.
        if (w0 <= 1) assert.ok(last < 0.02, `from ${w0} it is still at ${last}`);
      }
    });
  });
}

describe('C++ follows TypeScript', () => {
  it('spin-up, coast and a second start stay within 2 %', () => {
    const js = seg();
    const cpp = seg();
    for (let i = 0; i < 1800; i++) {
      const drive = i < 700 ? 0.8 : i < 1300 ? 0 : 0.3;
      plants.js(js, DT, drive);
      plants.wasm(cpp, DT, drive);
      assert.ok(relDiff(js.segOmega, cpp.segOmega) < 1e-4, `frame ${i}: ${js.segOmega} vs ${cpp.segOmega}`);
      assert.ok(Math.abs(js.corona - cpp.corona) < 1e-4);
    }
  });

  it('a headless C++ run reads the same speed in its own units', () => {
    const headless = m.SEGSim.fromModule(mod);
    headless.setMode(0);
    headless.setDrive(0.5);
    headless.setSegInputs(0.5, 100);
    const js = seg();
    let res;
    for (let i = 0; i < 600; i++) {
      res = headless.step(DT, 0);
      plants.js(js, DT, 0.5);
    }
    assert.ok(relDiff(res.rpm, js.segOmega * m.SEG_DRIVE.omegaRefRpm) < 1e-3, `${res.rpm} rpm`);
    assert.ok(relDiff(res.omega, res.rpm * Math.PI / 30) < 1e-5);
    headless.dispose?.();
  });

  it('a load torque brakes and never drives it backwards', () => {
    const raw = new mod.SEGSimulator();
    try {
      raw.setMode(0);
      raw.setDrive(0.2);
      for (let i = 0; i < 600; i++) raw.step(DT, 0);
      const free = raw.getOmega();
      for (let i = 0; i < 600; i++) raw.step(DT, 0.05);
      const loaded = raw.getOmega();
      assert.ok(loaded < free && loaded > 0, `${free} → ${loaded}`);
      for (let i = 0; i < 1200; i++) raw.step(DT, 5);
      assert.equal(raw.getOmega(), 0);
    } finally {
      raw.delete();
    }
  });
});

describe('a restored snapshot', () => {
  it('coasts down in C++ from the speed it was saved at', () => {
    const running = seg();
    for (let i = 0; i < 300; i++) plants.wasm(running, DT, 1);
    const vec = m.savePlantState(sim.raw, 0, mod);
    const other = m.SEGSim.fromModule(mod);
    other.setMode(0);
    assert.ok(m.loadPlantState(other.raw, 0, vec, m.PLANT_STATE_LAYOUT_HASH, mod));
    other.setDrive(0);
    let last = running.segOmega * m.SEG_DRIVE.omegaRefRpm;
    for (let i = 0; i < 300; i++) {
      const { rpm } = other.step(DT, 0);
      assert.ok(rpm <= last * (1 + 1e-6), `frame ${i}: ${last} → ${rpm}`);
      last = rpm;
    }
    other.dispose?.();
  });
});

describe('the operator', () => {
  for (const [name, step] of Object.entries(plants)) {
    it(`START spins it up and STOP lets it coast to rest (${name})`, () => {
      const op = new m.SEGOperatorState();
      op.driveLevel = 0.5;
      op.start();
      for (let i = 0; i < 1200; i++) op.step(DT, step);
      assert.ok(op.physics.segOmega > 0.25, `only reached ${op.physics.segOmega}`);
      op.stop();
      let last = op.physics.segOmega;
      for (let i = 0; i < 2400; i++) {
        op.step(DT, step);
        assert.ok(op.physics.segOmega <= last);
        last = op.physics.segOmega;
      }
      assert.ok(last < 1e-3, `still at ${last}`);
      assert.equal(op.status, 'standby');
    });
  }

  it('mirrors its whole plant into a bench', () => {
    const op = new m.SEGOperatorState();
    op.start();
    for (let i = 0; i < 100; i++) op.step(DT);
    const bench = seg();
    op.mirrorTo(bench);
    for (const key of m.SEG_STATE_KEYS) assert.equal(bench[key], op.physics[key], key);
  });
});
