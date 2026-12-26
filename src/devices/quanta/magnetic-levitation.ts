/**
 * Magnetic bearing / levitation demo — first Quanta Magnetics catalog entry.
 *
 * Simplified physics: NdFeB ring stack provides lift; eddy-current damping
 * stabilises vertical oscillation (educational model, not full Earnshaw solve).
 *
 * References:
 *   - Halbach array field enhancement (K. Halbach, Nucl. Instrum. Methods, 1980)
 *   - Passive magnetic levitation with diamagnetic/eddy stabilization (Berry, Eur. J. Phys., 1996)
 */

import { estimateHalbachFieldT, MAGNET_BR } from './halbach-field';
import { MAGLEV, PHYSICAL_CONSTANTS } from '../../../generated/physics-constants';
import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { catalogIdentity } from '../../../generated/device-catalog';

/**
 * Gap spring–damper parameters — the single set shared with the C++ plant.
 * Generated from physics/constants.json (`maglev` block) into `MAGLEV` (TS)
 * and `power_gen::MaglevConstants` (C++). Do not re-literal SI numbers here.
 */
export { MAGLEV };

/**
 * Estimate surface B for a Halbach-like ring (order-of-magnitude, educational).
 */
export { estimateHalbachFieldT } from './halbach-field';

/**
 * @param drive 0..1 from speed slider
 */
export const stepMagLevPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const m = MAGLEV;
  const gapTarget = m.gapTargetBaseM + m.gapTargetSpanM * drive;

  const gap = state.maglevGap ?? gapTarget;
  const vel = state.maglevGapVel ?? 0;
  const lift = m.kSpringNm * (gapTarget - gap) * (m.liftDriveBase + m.liftDriveSpan * drive);
  const grav = m.massKg * PHYSICAL_CONSTANTS.G;
  const accel = (lift - grav) / m.massKg;
  // Semi-implicit Euler with the eddy-damping term taken *implicitly* (the
  // same treatment the Lorentz sled gives its linear-in-v terms), plus wall
  // restitution — zero outward velocity at the clamps. Explicit damping is
  // unstable here: c·dt/m = 14·(1/60)/0.045 ≈ 5.2 ≫ 2, which turned the
  // floater into a period-2 orbit slapping the 4 mm / 60 mm clamps every
  // frame instead of levitating. Mirrors _stepMaglev in
  // cpp/src/plant/maglev_plant.cpp.
  let newVel = (vel + accel * dt) / (1 + (m.cDampNsm / m.massKg) * dt);
  let newGap = gap + newVel * dt;
  if (newGap < m.gapMinM) { newGap = m.gapMinM; newVel = Math.max(0, newVel); }
  if (newGap > m.gapMaxM) { newGap = m.gapMaxM; newVel = Math.min(0, newVel); }

  const err = Math.abs(newGap - gapTarget) / Math.max(gapTarget, 0.01);
  state.maglevGap = newGap;
  state.maglevGapVel = newVel;
  state.maglevGapMm = newGap * 1000;
  state.maglevFieldT = estimateHalbachFieldT(newGap);
  state.maglevLiftN = Math.max(0, lift);
  state.maglevRpm = drive * m.rpmMax * (m.rpmErrBase + m.rpmErrSpan * (1 - err));
  state.energyLevel = Math.min(1, drive * 0.55 + (1 - err) * 0.45);
};

export function createMagLevPhysicsState(): Partial<DevicePhysicsState> {
  return {
    maglevGap: MAGLEV.gapInitialM,
    maglevGapVel: 0,
    maglevGapMm: MAGLEV.gapInitialM * 1000,
    maglevFieldT: estimateHalbachFieldT(MAGLEV.gapInitialM),
    maglevLiftN: 0,
    maglevRpm: 0
  };
}

export const MAGLEV_REFERENCES = [
  {
    title: 'Design of permanent multipole magnets with oriented rare earth cobalt material',
    authors: 'K. Halbach',
    year: 1980,
    note: 'Halbach array — field concentration on one side of a magnet ring'
  },
  {
    title: 'The levitation of spinning magnets',
    authors: 'M. V. Berry',
    year: 1996,
    note: 'Gyroscopic / eddy stabilization in passive magnetic levitation demos'
  },
  {
    title: 'NdFeB N52 magnet specifications',
    authors: 'ValidatedConstants.MAGNET_BR',
    year: 2018,
    note: `Remanence B_r ≈ ${MAGNET_BR.toFixed(2)} T (CODATA-backed constants module)`
  }
];

const maglevComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance, ctx) => {
  const gapN = instance.physicsState?.energyLevel ?? instance.energyLevel;
  return Math.min(1.0, gapN * 0.7 + ctx.speedNorm * 0.3);
};

export const magneticLevitationPlugin: DevicePlugin = {
  ...catalogIdentity('maglev'),
  description: 'Quanta Magnetics — Magnetic Levitation: Halbach ring stack lifts a conductive floater; eddy-current damping stabilises the gap. Watch air gap, B-field estimate, and lift proxy in telemetry.',
  particleUniforms: (s) => [s.maglevGap ?? 0.018, s.maglevFieldT ?? 0.5, 0, 0],
  seedParticle: (rand) => {
    const r = 0.8 + rand() * 2.2;
    const a = rand() * Math.PI * 2;
    return [Math.cos(a) * r, 0.6 + rand() * 0.8, Math.sin(a) * r];
  },
  loadDraw: () => import('./magnetic-levitation-draw'),
  needsPhysicsState: true,
  wasmSkipsJsPhysics: true,
  defaults: {
    particleCount: 5000,
    color: [0.2, 0.88, 1.0],
    cameraOffset: [0, 3.5, 11]
  },
  references: MAGLEV_REFERENCES,
  telemetrySchema: {
    maglevGapMm: { label: 'Air gap', unit: 'mm', source: 'sim' },
    maglevFieldT: { label: 'B-field (est.)', unit: 'T', source: 'fallback-physics' },
    maglevLiftN: { label: 'Lift proxy', unit: 'N', source: 'sim' },
    maglevRpm: { label: 'Floater spin', unit: 'RPM', source: 'sim' }
  },
  createPhysicsState: createMagLevPhysicsState,
  stepPhysics: stepMagLevPhysics,
  computeRawEnergy: maglevComputeRawEnergy,
  wantsThermalHaze: true
};
