/**
 * SEG roller motion, coil ring and pickup — the rules every SEG view shares
 * (src/seg-kinematics.ts, src/seg-coil-layout.ts, src/seg-layout.ts).
 *
 *  1. Layout: neighbouring rollers are a gap apart along the chord.
 *  2. Rollers stand upright and spin R/r times per orbit, the way they orbit.
 *  3. One phase: mesh instances, plan view and field sources agree exactly;
 *     spacing stays equal and nothing overlaps over ten minutes of drive
 *     changes; a drive change never moves a roller discontinuously.
 *  4. Coils stand outside the outer rollers, inside the cage, in every preset.
 *  5. The outer ring is what the pickup coils read.
 *  6. The shader and the remaining call sites keep to the same rules.
 *
 * The session side (pause, snapshot, reset) is seg-phase-session.test.mjs; the
 * WGSL pass against this twin on a GPU is gpu/golden-rollers.test.mjs.
 *
 * Usage: node --test scripts/tests/seg-motion.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bundleTs, ROOT } from '../test-harness.mjs';

const m = await bundleTs({
  contents: [
    "export { computeSEGLayout, computeRollerPositionsXZ } from './src/seg-layout.ts';",
    "export * as kin from './src/seg-kinematics.ts';",
    "export * as coil from './src/seg-coil-layout.ts';",
    "export { buildAllRollerInstances } from './src/seg-roller-model.ts';",
    "export { computeFrameDimensions } from './src/seg-frame-model.ts';",
    "export { FIELD_BUILDERS } from './src/physics/field-builders.ts';"
  ].join('\n'),
  sourcefile: 'seg-motion-entry.ts'
});

const PRESETS = ['searl', 'roschin', 'legacy'];
const TAU = Math.PI * 2;
const src = (p) => readFileSync(join(ROOT, p), 'utf8');

/** Roller centres of one ring from the flat [x, z, …] array. */
function ringCentres(layout, xz, ringIndex) {
  let first = 0;
  for (let i = 0; i < ringIndex; i++) first += layout.rings[i].count;
  const n = layout.rings[ringIndex].count;
  return Array.from({ length: n }, (_, k) => [xz[(first + k) * 2], xz[(first + k) * 2 + 1]]);
}

describe('1. layout: rollers are a gap apart along the chord', () => {
  for (const preset of PRESETS) {
    it(`${preset}: 2R·sin(π/N) − d = gap, and each ring clears its stator`, () => {
      const layout = m.computeSEGLayout(preset, 1);
      for (const ring of layout.rings) {
        const chord = 2 * ring.orbitRadiusM * Math.sin(Math.PI / ring.fullCount);
        assert.ok(Math.abs(chord - ring.rollerDiameterM - ring.gapM) < 1e-12,
          `ring ${ring.index}: chord ${chord} − d ${ring.rollerDiameterM} is not the gap ${ring.gapM}`);
        assert.ok(Math.abs(ring.orbitRadiusM - ring.rollerRadiusM - ring.gapM - ring.statorOuterM) < 1e-12,
          `ring ${ring.index}: roller is not one gap off its stator`);
        // Square stators; the innermost one also fills the gap to the shaft.
        const width = ring.statorOuterM - ring.statorInnerM - layout.statorHeightM;
        assert.ok(width > -1e-9 && width < ring.gapM + 1e-9, `ring ${ring.index}: stator is ${width} wider than it is tall`);
      }
    });
  }

  it('searl: outer orbit 1.5 m; spin ratios R/r', () => {
    const layout = m.computeSEGLayout('searl', 1);
    assert.ok(Math.abs(layout.outerRadiusM - 1.5) < 1e-9);
    const ratios = layout.rings.map((r) => m.kin.rollerSpinRatio(r));
    // 1 / (sin(π/N) − g/2R): a little above the 3.21 / 8.05 / 11.27 of the arc rule.
    for (const [i, want] of [3.26, 8.07, 11.28].entries()) {
      assert.ok(Math.abs(ratios[i] - want) < 0.01, `ring ${i}: R/r = ${ratios[i]}`);
    }
  });
});

describe('2. rollers stand upright and roll without slip', () => {
  for (const preset of PRESETS) {
    it(`${preset}: every roller's axis is vertical at several phases`, () => {
      const layout = m.computeSEGLayout(preset, 1);
      for (const phase of [0, 0.37, 5, 123.456, 4000]) {
        const inst = m.buildAllRollerInstances(phase, layout);
        for (let i = 0; i < layout.totalRollers; i++) {
          const [x, y, z, w] = inst.subarray(i * 12 + 4, i * 12 + 8);
          assert.equal(x, 0, `roller ${i} at phase ${phase}: quaternion x`);
          assert.equal(z, 0, `roller ${i} at phase ${phase}: quaternion z`);
          assert.ok(Math.abs(y * y + w * w - 1) < 1e-6, `roller ${i}: not a unit quaternion`);
          assert.equal(inst[i * 12 + 1], 0, `roller ${i}: off the ring plane`);
        }
      }
    });

    it(`${preset}: spin ÷ orbit = R/r per ring, same sense as the orbit (−Y)`, () => {
      const layout = m.computeSEGLayout(preset, 1);
      const dPhase = 1e-3;
      const a = m.buildAllRollerInstances(2, layout);
      const b = m.buildAllRollerInstances(2 + dPhase, layout);
      let flat = 0;
      for (const ring of layout.rings) {
        for (let k = 0; k < ring.count; k++, flat++) {
          const o = flat * 12;
          const orbit = Math.atan2(b[o + 2], b[o]) - Math.atan2(a[o + 2], a[o]);
          const dOrbit = Math.atan2(Math.sin(orbit), Math.cos(orbit));
          // Rotation about −Y by θ: q = (0, −sin θ/2, 0, cos θ/2).
          const theta = (q) => 2 * Math.atan2(-q[o + 5], q[o + 7]);
          const spin = theta(b) - theta(a);
          const dSpin = Math.atan2(Math.sin(spin), Math.cos(spin));
          assert.ok(dOrbit > 0, 'the phase advances the orbit x → z');
          const ratio = dSpin / dOrbit;
          const want = ring.orbitRadiusM / ring.rollerRadiusM;
          assert.ok(Math.abs(ratio - want) < 2e-3 * want, `ring ${ring.index} roller ${k}: spin/orbit ${ratio} vs R/r ${want}`);
        }
      }
    });
  }

  it('the spin is no-slip: the contact point of the roller is at rest on the ring', () => {
    const ring = m.computeSEGLayout('searl', 1).rings[1];
    const R = ring.orbitRadiusM, r = ring.rollerRadiusM;
    const contact = (a) => {
      // A material point of the roller that touches the ring at angle a0.
      const a0 = 0.7;
      const local = [-r * Math.cos(a0), -r * Math.sin(a0)]; // points at the device axis at a0
      const theta = m.kin.rollerSpinAngle(ring, a) - m.kin.rollerSpinAngle(ring, a0);
      const c = Math.cos(theta), s = Math.sin(theta);
      return [R * Math.cos(a) + local[0] * c - local[1] * s, R * Math.sin(a) + local[0] * s + local[1] * c];
    };
    const h = 1e-5;
    const p0 = contact(0.7 - h), p1 = contact(0.7 + h);
    const speed = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / (2 * h);
    assert.ok(speed < 1e-6 * R, `contact point moves at ${speed} per rad of orbit`);
  });
});

describe('3. one phase for every view', () => {
  /** A drive schedule: spin-up, steps, a stop, a restart, slow motion. */
  const omegaAt = (t) => {
    if (t < 30) return t / 30;
    if (t < 120) return 1;
    if (t < 121) return 0.2;       // a step down
    if (t < 200) return 0.2 + 0.8 * Math.abs(Math.sin(t));
    if (t < 260) return 0;         // stopped
    if (t < 400) return 1.2;
    return 0.5 + 0.5 * Math.sin(t * 0.05);
  };

  for (const preset of PRESETS) {
    it(`${preset}: plan view = 3D positions = field sources at the same phase`, () => {
      const layout = m.computeSEGLayout(preset, 1);
      for (const phase of [0, 1.234, 77.7]) {
        const plan = m.computeRollerPositionsXZ(phase, layout);
        const mesh = m.buildAllRollerInstances(phase, layout);
        const magnets = [];
        m.FIELD_BUILDERS.segMagnets(
          { deviceId: 'seg', state: {}, time: 999, unitM: 1 / layout.worldScale, segLayout: layout, segPhase: phase, segOmega: 0.3 },
          {}, 1, { cylinder: (p) => magnets.push(p) }, { push: () => {} }
        );
        // An annulus is two cylinders on one centre; the ring magnets sit on the axis.
        const centres = magnets.filter((p, i) => Math.hypot(p[0], p[2]) > 0 && p.join() !== magnets[i - 1]?.join());
        assert.equal(centres.length, layout.totalRollers);
        for (let i = 0; i < layout.totalRollers; i++) {
          assert.equal(Math.fround(plan[i * 2]), mesh[i * 12], `roller ${i}: x`);
          assert.equal(Math.fround(plan[i * 2 + 1]), mesh[i * 12 + 2], `roller ${i}: z`);
          assert.ok(Math.abs(centres[i][0] * layout.worldScale - plan[i * 2]) < 1e-5, `roller ${i}: field source x`);
          assert.ok(Math.abs(centres[i][2] * layout.worldScale - plan[i * 2 + 1]) < 1e-5, `roller ${i}: field source z`);
        }
      }
    });

    it(`${preset}: ten minutes of drive changes — equal spacing, no overlap, no jump`, () => {
      const layout = m.computeSEGLayout(preset, 1);
      const ws = layout.worldScale;
      const dt = 1 / 60;
      let phase = 0;
      let prev = Float32Array.from(m.computeRollerPositionsXZ(phase, layout));
      let worstStep = 0;
      for (let f = 0; f < 600 * 60; f++) {
        const t = f * dt;
        const omega = omegaAt(t);
        const before = phase;
        phase = m.kin.advanceSegPhase(phase, omega, dt);
        assert.ok(phase >= before, 'the phase never runs backwards');
        const xz = m.computeRollerPositionsXZ(phase, layout);

        // Continuity, every frame: a roller moves at most its orbit speed × dt,
        // whatever the drive did since the last frame.
        let flat = 0;
        for (const ring of layout.rings) {
          const limit = m.kin.segPhaseRate(1.2) * ring.speed * ring.orbitRadiusM * ws * dt * 1.001 + 1e-5;
          for (let k = 0; k < ring.count; k++, flat++) {
            const step = Math.hypot(xz[flat * 2] - prev[flat * 2], xz[flat * 2 + 1] - prev[flat * 2 + 1]);
            worstStep = Math.max(worstStep, step / limit);
            assert.ok(step <= limit, `t = ${t.toFixed(2)} s, ring ${ring.index} roller ${k}: moved ${step} in one frame (limit ${limit})`);
          }
        }
        prev.set(xz);

        if (f % 600 !== 0 && f !== 600 * 60 - 1) continue;
        // Spacing and clearance, every 10 s and at the end.
        for (const ring of layout.rings) {
          const pts = ringCentres(layout, xz, ring.index);
          const chord = 2 * ring.orbitRadiusM * ws * Math.sin(Math.PI / ring.count);
          for (let k = 0; k < pts.length; k++) {
            const n = pts[(k + 1) % pts.length];
            const d = Math.hypot(n[0] - pts[k][0], n[1] - pts[k][1]);
            assert.ok(Math.abs(d - chord) < 1e-4 * chord, `t = ${t.toFixed(0)} s, ring ${ring.index}: spacing ${d} vs ${chord}`);
            assert.ok(d > 2 * ring.rollerRadiusM * ws, `t = ${t.toFixed(0)} s, ring ${ring.index}: rollers ${k} and ${k + 1} overlap`);
          }
        }
        // Rollers of different rings never meet either.
        for (let a = 0; a < layout.rings.length; a++) {
          for (let b = a + 1; b < layout.rings.length; b++) {
            const ra = layout.rings[a], rb = layout.rings[b];
            assert.ok((rb.orbitRadiusM - rb.rollerRadiusM) - (ra.orbitRadiusM + ra.rollerRadiusM) > 0);
          }
        }
      }
      assert.ok(phase > 100, `the schedule ran (${phase.toFixed(1)} rad)`);
      assert.ok(worstStep > 0.5, 'the continuity bound is tight enough to mean something');
    });
  }

  it('a stopped SEG does not creep, and a paused step (dt = 0) changes nothing', () => {
    assert.equal(m.kin.advanceSegPhase(3.5, 0, 1 / 60), 3.5);
    assert.equal(m.kin.advanceSegPhase(3.5, -0.2, 1 / 60), 3.5);
    assert.equal(m.kin.advanceSegPhase(3.5, 1, 0), 3.5);
    assert.equal(m.kin.advanceSegPhase(3.5, NaN, 1 / 60), 3.5);
  });

  it('the GPU ring phases are the same angles, wrapped', () => {
    const layout = m.computeSEGLayout('searl', 1);
    const phase = 98765.4321;
    const u = m.kin.packRingPhases(phase, layout, new Float32Array(8));
    for (const ring of layout.rings) {
      const orbit = phase * ring.speed;
      const same = (got, want) => Math.abs(Math.atan2(Math.sin(got - want), Math.cos(got - want))) < 1e-5;
      assert.ok(u[ring.index] >= 0 && u[ring.index] < TAU + 1e-6);
      assert.ok(same(u[ring.index], orbit), `ring ${ring.index}: orbit`);
      assert.ok(same(u[4 + ring.index], orbit * ring.orbitRadiusM / ring.rollerRadiusM), `ring ${ring.index}: spin`);
    }
    assert.equal(u[3], 0);
    assert.equal(u[7], 0);
  });

  it('a mirrored rig shows its own rotor angle; otherwise the session phase', () => {
    assert.equal(m.kin.displaySegPhase({ segPhase: 2 }), 2);
    assert.equal(m.kin.displaySegPhase(null), 0);
    assert.equal(m.kin.displaySegPhase({ segPhase: 2, hardwareBridge: { isConnected: true, twinMode: 'estimate', actualPhase: 90 } }), 2);
    assert.ok(Math.abs(m.kin.displaySegPhase({ segPhase: 2, hardwareBridge: { isConnected: true, mirrorEnabled: true, actualPhase: 90 } }) - Math.PI / 2) < 1e-12);
  });
});

describe('4. coils stand just outside the outer rollers', () => {
  for (const preset of PRESETS) {
    for (const quality of [1, 0.5, 0.2]) {
      it(`${preset} (quality ${quality}): rollers < pickups < electromagnets < cage`, () => {
        const layout = m.computeSEGLayout(preset, quality);
        const c = m.coil.computeSegCoilLayout(layout);
        const ws = layout.worldScale;
        const envelope = Math.max(...layout.rings.map((r) => (r.orbitRadiusM + r.rollerRadiusM) * ws));
        assert.ok(Math.abs(c.envelopeRadius - envelope) < 1e-9);
        assert.ok(c.clearance > 0);
        assert.ok(Math.abs(c.pickup.radius - (envelope + c.clearance + c.pickup.meshRadius)) < 1e-9,
          'pickup = envelope + clearance + half the coil depth');
        assert.ok(c.pickup.radius - c.pickup.meshRadius > envelope, 'pickup coils clear the outer rollers');
        assert.ok(c.electromagnet.radius - c.electromagnet.meshRadius > c.pickup.radius + c.pickup.meshRadius,
          'electromagnets clear the pickup coils');
        const cage = m.computeFrameDimensions(layout).cageR;
        assert.ok(c.electromagnet.radius + c.electromagnet.meshRadius < cage, `electromagnets inside the cage (${cage})`);
        // "Just outside": within a roller diameter of the envelope.
        const outer = layout.rings[layout.rings.length - 1];
        assert.ok(c.electromagnet.radius - envelope < 2 * outer.rollerRadiusM * ws, 'the coil ring hugs the device');
        assert.ok(c.arcRadius > envelope && c.arcRadius < c.pickup.radius);
      });
    }
  }

  it('no fixed coil radius is left in the code', () => {
    for (const file of ['src/devices/core/seg-update.ts', 'src/device-geometry.ts']) {
      assert.doesNotMatch(src(file), /\b7\.[02]\b/, `${file} still places a coil at 7.0 / 7.2`);
    }
  });
});

describe('5. the pickup coils read the outer ring', () => {
  for (const preset of PRESETS) {
    it(`${preset}: energy comes from the outer-ring rollers and scales with ω`, () => {
      const layout = m.computeSEGLayout(preset, 1);
      const coils = m.coil.computeSegCoilLayout(layout);
      const xz = m.computeRollerPositionsXZ(1.1, layout);
      const full = m.coil.computePickupCoilEnergies(layout, coils, xz, 1);
      assert.equal(full.length, m.coil.SEG_PICKUP_COIL_COUNT);
      assert.ok(full.every((e) => e > 0 && e <= 0.5 && Number.isFinite(e)), `every coil reads something: ${Array.from(full)}`);

      // Take the outer ring away: what is left is further off and reads less.
      const outer = layout.rings[layout.rings.length - 1];
      const first = layout.totalRollers - outer.count;
      const without = Float32Array.from(xz);
      for (let r = first; r < layout.totalRollers; r++) { without[r * 2] = 1e6; without[r * 2 + 1] = 1e6; }
      const rest = m.coil.computePickupCoilEnergies(layout, coils, without, 1);
      for (let i = 0; i < full.length; i++) assert.ok(rest[i] < full[i], `coil ${i}: ${rest[i]} without the outer ring vs ${full[i]}`);

      const half = m.coil.computePickupCoilEnergies(layout, coils, xz, 0.5);
      for (let i = 0; i < full.length; i++) assert.ok(Math.abs(half[i] - full[i] / 2) < 1e-6, 'energy ∝ ω');
      assert.ok(m.coil.computePickupCoilEnergies(layout, coils, xz, 0).every((e) => e === 0), 'a stopped SEG induces nothing');
    });
  }

  it('searl: the nearest roller to every coil has a flat index ≥ 35', () => {
    const layout = m.computeSEGLayout('searl', 1);
    assert.equal(layout.totalRollers, 70);
    const coils = m.coil.computeSegCoilLayout(layout);
    const xz = m.computeRollerPositionsXZ(0.4, layout);
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * TAU;
      let best = -1, bestD = Infinity;
      for (let r = 0; r < 70; r++) {
        const d = Math.hypot(Math.cos(a) * coils.pickup.radius - xz[r * 2], Math.sin(a) * coils.pickup.radius - xz[r * 2 + 1]);
        if (d < bestD) { bestD = d; best = r; }
      }
      assert.ok(best >= 35, `coil ${i}: nearest roller ${best}`);
      assert.ok(bestD < coils.pickupFalloff, `coil ${i}: nearest roller is inside the falloff`);
    }
  });

  it('a passing roller modulates a coil: closest when it is in line', () => {
    const layout = m.computeSEGLayout('roschin', 1);
    const coils = m.coil.computeSegCoilLayout(layout);
    const ring = layout.rings[0];
    const e = (phase) => m.coil.computePickupCoilEnergies(layout, coils, m.computeRollerPositionsXZ(phase, layout), 1)[0];
    // Roller 0 sits at angle 0 (coil 0) at phase 0, and half-way to its neighbour at π/N.
    assert.ok(e(0) > e((Math.PI / ring.count) / ring.speed), 'in line reads more than between two rollers');
  });
});

describe('6. no second copy of the motion', () => {
  const MOTION_FILES = [
    'src/shaders/passes/seg-roller-compute.wgsl',
    'src/seg-roller-model.ts',
    'src/seg-layout.ts',
    'src/physics/field-builders.ts',
    'src/renderers/shared/device-physics.ts',
    'src/devices/core/seg-update.ts',
    'src/seg-diagram-2d.ts',
    'src/renderers/webgl2/core-benches.js'
  ];
  for (const file of MOTION_FILES) {
    it(`${file}: no per-roller jitter, start-up ramp or time × speed`, () => {
      const text = src(file);
      assert.doesNotMatch(text, /speedJitter|jitterNoise|startupRamp|127\.3/);
      assert.doesNotMatch(text, /time \* 0\.5 \* (ring\.)?speed|t \* 0\.5 \* (ring\.)?speed/);
    });
  }

  it('seg-roller-compute.wgsl: vertical axis, R/r, ring phases from the uniform', () => {
    const wgsl = src('src/shaders/passes/seg-roller-compute.wgsl');
    assert.match(wgsl, /r\.rotation = vec4f\(0\.0, -sin\(halfAngle\), 0\.0, cos\(halfAngle\)\);/);
    assert.match(wgsl, /uniforms\.ringOrbit\[ringIdx\]/);
    assert.match(wgsl, /uniforms\.ringSpin\[ringIdx\]/);
    assert.doesNotMatch(wgsl, /uniforms\.time/);
    assert.doesNotMatch(wgsl, /gearRatio \* 0\.5/);
  });

  it('the plan view reads the phase, not a clock', () => {
    const text = src('src/seg-diagram-2d.ts');
    assert.match(text, /displaySegPhase\(v\)/);
    assert.doesNotMatch(text, /performance\.now/);
    assert.doesNotMatch(text, /ang \* 3\.0/);
  });

  it('both renderers shade a roller in its own frame, so the pole marks turn with it', () => {
    assert.match(src('src/shaders/passes/seg-enhanced-vert.wgsl'), /output\.rollerLocal = vec4f\(input\.position, isRoller\);/);
    assert.match(src('src/shaders/passes/seg-enhanced-frag.wgsl'), /rollerBarrelShading\(rollerPos,/);
    const glsl = src('src/renderers/webgl2/shaders.js');
    assert.match(glsl, /quatRotate\(a_instanceRot, scaled\)/);
    assert.match(glsl, /atan\(v_localPos\.z, v_localPos\.x\)/);
  });
});
