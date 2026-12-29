/**
 * One SEG rotor plant, in C++ and TypeScript (#306, #305, ADR-0024).
 *
 * It lives twice — src/physics/seg-roller-plant.ts and
 * cpp/src/plant/seg_rotor.cpp — and `test:golden` compares the native build
 * after one second. Here: the shipped WASM, whole runs, what a drive of zero
 * may do, that the C++ plant holds nothing of its own, and the magnetic hold:
 * grip, release and recapture, and where the energy goes.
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
    export * from './src/physics/seg-hold.ts';
    export { advanceSegSlipPhase } from './src/seg-kinematics.ts';
    export { SEG_FORCE_LAYOUTS } from './generated/seg-forces.ts';
    export { createDevicePhysicsState } from './src/renderers/shared/device-physics.ts';
    export { SEGOperatorState } from './src/seg-operator-state.ts';
    export { SEGSim } from './src/wasm/sim.ts';
    export { migratePlantState } from './src/session/plant-snapshot-migrate.ts';
    export { savePlantState, loadPlantState } from './src/wasm/plant-state-io.ts';
    export { DEVICE_STATE_LAYOUT, PLANT_STATE_LAYOUT_HASH } from './generated/device-state.ts';
    export { SEG_DRIVE, SEG_HOLD } from './generated/physics-constants.ts';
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
  it('is the catalog state block, in order', () => {
    const fields = m.DEVICE_STATE_LAYOUT.seg.fields.filter((f) => f.cpp && !f.cpp.startsWith('@'));
    assert.deepEqual([...m.SEG_STATE_SCALARS, ...m.SEG_STATE_RINGS, null], fields.map((f) => f.key), 'the C++ phase, last, has no key');
    assert.equal(m.SEG_STATE_FLOATS, fields.reduce((n, f) => n + (f.count ?? 1), 0));
    for (const f of fields) if (m.SEG_STATE_RINGS.includes(f.key)) assert.equal(f.count, m.SEG_RINGS, f.key);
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
    for (const key of [...m.SEG_STATE_SCALARS, ...m.SEG_STATE_RINGS, 'segPhase', 'segSlipPhase']) {
      assert.deepEqual(bench[key], op.physics[key], key);
    }
    op.physics.segSpin[0] = 9;
    assert.notEqual(bench.segSpin[0], 9, 'the bench shares the operator\'s arrays');
  });

  it('a machine that starts at speed starts with its rollers out: a new preset, an old snapshot', () => {
    const op = new m.SEGOperatorState();
    op.physics.segOmega = 0.28;
    op.segLayoutIndex = 1;
    assert.deepEqual(m.segRingHolds(op.physics).map((r) => r.status), ['released']);
    op.physics.segOmega = 0.5 * m.segReleaseOmega(seg()); // Searl's
    op.segLayoutIndex = 0;
    assert.deepEqual(statuses(op.physics), ['held', 'held', 'held']);

    // Version 2, full drive, at the speed it balances at. Rollers started on
    // their spacers would be thrown out at once and take 0.3 % of the speed.
    const devices = { seg: { segOmega: 1, corona: 1, energyLevel: 1, magneticFieldStrength: 1 } };
    const warnings = [];
    assert.deepEqual(m.migratePlantState(devices, 2, warnings), ['seg']);
    assert.equal(warnings.length, 1);
    const old = seg({ segOmega: 1, magneticFieldStrength: 1 });
    for (const key of ['segOutM', 'segSpin']) old[key] = [0, 1, 2].map((i) => devices.seg[`${key}[${i}]`]);
    assert.ok(old.segOutM.every((out) => out > 0) && old.segSpin.every((w) => w === 1));
    run(plants.js, old, 1, 1);
    assert.ok(Math.abs(old.segOmega - 1) < 1e-4, `the restored speed moved to ${old.segOmega}`);
  });
});

/** Run a plant for `seconds`; `each` sees the state after every frame. */
function run(step, s, seconds, drive, each) {
  for (let i = 0; i < seconds * 60; i++) {
    step(s, DT, drive);
    each?.(s, i);
  }
  return s;
}
const layouts = () => m.SEG_FORCE_LAYOUTS.flatMap((l, segLayoutIndex) => [1, -1].map((segPolarity) => ({ segLayoutIndex, segPolarity, name: `${l.id} ${segPolarity > 0 ? 'alternating' : 'same'}` })));
const statuses = (s) => m.segRingHolds(s).map((r) => r.status);

for (const [name, step] of Object.entries(plants)) {
  describe(`magnetic hold (${name})`, () => {
    it('below the release speed the rollers stay on their spacers and roll without slip', () => {
      const s = seg();
      const target = 0.8 * m.segReleaseOmega(s);
      run(step, s, 20, m.segDriveFor(target, s.magneticFieldStrength));
      assert.ok(relDiff(s.segOmega, target) < 0.05, `settled at ${s.segOmega}, wanted ${target}`);
      assert.deepEqual(statuses(s), ['held', 'held', 'held']);
      for (const spin of s.segSpin) assert.ok(relDiff(spin, s.segOmega) < 1e-6, `spin ${spin} vs orbit ${s.segOmega}`);
      assert.deepEqual([...s.segOutM, ...s.segUpM], [0, 0, 0, 0, 0, 0]);
    });

    it('each ring lets go at √(F / (m·R))', () => {
      for (const { segLayoutIndex, segPolarity, name: what } of layouts()) {
        m.SEG_FORCE_LAYOUTS[segLayoutIndex].rings.forEach((ring, i) => {
          const pull = ring.even[0] - segPolarity * ring.odd[0];
          const layout = m.segForceLayout(segLayoutIndex);
          const rate = Math.sqrt(pull / (ring.massKg * ring.orbitM));
          const w = rate * ring.orbitM / m.segRefSpeed(layout);
          for (const [share, leaves] of [[0.999, false], [1.001, true]]) {
            const s = seg({ segLayoutIndex, segPolarity, segOmega: w * share });
            // Hold the speed: this asks what one speed does, not a run. Fine
            // steps, because a whole undriven frame loses 0.7 % of it.
            for (let k = 0; k < 400; k++) { step(s, 1e-4, 0); s.segOmega = w * share; }
            assert.equal(s.segOutM[i] > 0, leaves, `${what} ring ${i} at ${share} × release: out ${s.segOutM[i]} m`);
          }
          const read = m.segRingHolds(seg({ segLayoutIndex, segPolarity }))[i];
          assert.ok(relDiff(read.releaseRpm, rate * 30 / Math.PI) < 1e-9, `${what} ring ${i} readout`);
        });
      }
    });

    it('past it the cage keeps them, and they land and roll again on the way down', () => {
      const s = run(step, seg(), 20, 0.5);
      const clearance = m.segClearance(m.segForceLayout(0));
      assert.deepEqual(statuses(s), ['released', 'released', 'released']);
      for (const x of s.segOutM) assert.ok(relDiff(x, clearance) < 1e-5, `out ${x}, cage at ${clearance}`);
      const seen = new Set();
      run(step, s, 30, 0, (now) => {
        for (const [i, x] of now.segOutM.entries()) assert.ok(x >= 0 && x <= clearance * (1 + 1e-6), `ring ${i} at ${x}`);
        statuses(now).forEach((v) => seen.add(v));
      });
      assert.deepEqual([...seen].sort(), ['held', 'released', 'slipping']);
      assert.equal(s.segOmega, 0, 'did not come to rest');
      assert.deepEqual([...s.segSpin, ...s.segOutM], [0, 0, 0, 0, 0, 0]);
    });

    it('a hard start slips: friction gives no more than gripMu × contact force', () => {
      const s = seg();
      step(s, DT, 1);
      assert.ok(statuses(s).some((v) => v !== 'held'));
      const ring = m.SEG_FORCE_LAYOUTS[0].rings[2];
      const pull = ring.even[0] - ring.odd[0];
      const rim = s.segSpin[2] * m.segRefSpeed(m.segForceLayout(0));
      const most = m.SEG_HOLD.gripMu * pull * DT / (ring.massKg * ring.spinInertiaRatio);
      assert.ok(rim > 0 && rim <= most * 1.001, `rim ${rim} m/s, friction allows ${most}`);
    });

    it('equal ring poles weaken the inner and middle hold', () => {
      const pulls = (segPolarity) => m.segRingHolds(seg({ segPolarity })).map((r) => r.pullN);
      const [alternating, same] = [pulls(1), pulls(-1)];
      assert.ok(same[0] < 0.15 * alternating[0] && same[1] < 0.3 * alternating[1], `${same} vs ${alternating}`);
      assert.ok(same[2] > alternating[2], 'the outer ring gains');
    });

    it('a lifted roller falls back onto its thrust face', () => {
      const s = seg({ segUpM: [0.0015, 0.001, 0.0005] });
      run(step, s, 2, 0);
      assert.deepEqual([...s.segUpM], [0, 0, 0]);
    });

    it('with the drive off the energy never rises, from any state', () => {
      // A fixed sequence: a failure has to reproduce.
      let seed = 7;
      const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      for (const { segLayoutIndex, segPolarity, name: what } of layouts()) {
        const clearance = m.segClearance(m.segForceLayout(segLayoutIndex));
        for (let trial = 0; trial < 12; trial++) {
          const three = (f) => [0, 1, 2].map(f);
          const top = [0.01, 0.05, 1][trial % 3];
          const s = seg({
            segLayoutIndex, segPolarity, segOmega: rand() * top, magneticFieldStrength: rand(), segLoadOhm: 5 + 200 * rand(),
            segOutM: three(() => rand() * clearance), segOutMs: three(() => rand() - 0.5),
            segUpM: three(() => rand() * clearance), segUpMs: three(() => rand() - 0.5),
            segSpin: three(() => rand() * top)
          });
          step(s, 1e-9, 0); // through float32 once, so the C++ run starts where it is measured
          let last = m.segEnergy(s);
          const scale = Math.abs(last) + 1;
          run(step, s, 8, 0, (now, i) => {
            const e = m.segEnergy(now);
            // float32 state: a rounding of 1e-7 of the energy is not a gain.
            assert.ok(e <= last + (name === 'js' ? 1e-12 : 3e-7) * scale, `${what} trial ${trial} frame ${i}: ${last} → ${e} J`);
            last = e;
          });
        }
      }
    });
  });
}

describe('energy balance', () => {
  /** Trapezoid of segPowers over a run, against the energy the rotor gained. */
  function balance(s, seconds, drive, dt = 1 / 240) {
    const sums = { driveW: 0, electricalW: 0, dragW: 0, rollingW: 0, slipW: 0, storedW: 0 };
    const start = m.segEnergy(s);
    let a = m.segPowers(s, drive);
    for (let i = 0; i < seconds / dt; i++) {
      m.stepSegPlant(s, dt, drive);
      const b = m.segPowers(s, drive);
      for (const key of Object.keys(sums)) sums[key] += dt * (a[key] + b[key]) / 2;
      a = b;
    }
    return { ...sums, gained: m.segEnergy(s) - start };
  }

  it('held: drive = energy gained + pickup + drag + rolling + slipping', () => {
    const s = seg({ segLoadOhm: 5, magneticFieldStrength: 1 });
    const b = balance(s, 10, m.segDriveFor(0.8 * m.segReleaseOmega(s), 1));
    assert.ok(Math.abs(b.storedW - b.gained) < 0.01 * b.driveW, JSON.stringify(b));
    assert.ok(b.rollingW > 0 && b.electricalW > 0 && b.dragW > b.rollingW);
  });

  it('through a release and back to rest', () => {
    const s = seg();
    const up = balance(s, 5, 0.5);
    assert.ok(Math.abs(up.storedW - up.gained) < 0.01 * up.driveW, JSON.stringify(up));
    const down = balance(s, 20, 0);
    assert.equal(down.driveW, 0);
    assert.ok(Math.abs(down.storedW - down.gained) < 0.01 * Math.abs(down.gained), JSON.stringify(down));
  });

  it('the pickup power is the operator gauge\'s, and it loads the rotor', () => {
    const op = new m.SEGOperatorState();
    op.magneticFieldStrength = 1;
    op.loadResistance = 40;
    op.physics.segOmega = 0.4;
    op.step(1e-6);
    const { power } = op.computeTelemetry(1e-6);
    assert.ok(relDiff(m.segPowers(op.physics, 0).electricalW, power) < 1e-3, `${power} W`);
    const [light, heavy] = [1e9, 1e-3].map((segLoadOhm) => run(plants.js, seg({ segOmega: 0.01, segLoadOhm, magneticFieldStrength: 1 }), 1, 0).segOmega);
    assert.ok(heavy < light * 0.99, `${heavy} vs ${light}`);
  });
});

describe('the drawn spin', () => {
  it('stands still in space once a ring has let go', () => {
    // At no-slip the spin runs at R/r of the orbit; a free roller keeps its own (here none).
    const slip = [0, 0, 0];
    const state = seg({ segOmega: 0.01, segSpin: [0, 0.01, 0] });
    m.advanceSegSlipPhase(slip, state, 0.1);
    const { rings } = m.SEG_FORCE_LAYOUTS[0];
    const orbit = m.SEG_DRIVE.phaseRate * 2 * 0.01 * 0.1;
    assert.ok(relDiff(slip[0], -orbit * rings[0].orbitM / rings[0].rollerM) < 1e-9, `${slip[0]}`);
    assert.equal(slip[1], 0);
  });
});
