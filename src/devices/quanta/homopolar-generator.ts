/**
 * Homopolar / Faraday disc generator — Quanta Magnetics catalog entry.
 *
 * Simplified educational model: rotating copper disc in axial B-field;
 * back-EMF from ε ≈ ½ B ω r² drives an L–R brushed radial circuit.
 *
 * References:
 *   - M. Faraday — electromagnetic induction (1831)
 *   - J. A. Wheeler, R. P. Feynman — homopolar generator literature
 */

import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { catalogIdentity } from '../../../generated/device-catalog';
import { HOMOPOLAR } from '../../../generated/physics-constants';
import { HomopolarState, PLANT_ODE } from '../../../generated/plant-ode';
import {
  addStats,
  advanceAdaptive,
  eulerFixed,
  integratorFor,
  isAdaptive,
  odeStats,
  rk4Fixed,
  toleranceOf,
  type OdePlant,
  type StepperState
} from '../../renderers/shared/integrate';

/**
 * Disc / circuit parameters — the single set shared with the C++ plant.
 * Generated from physics/constants.json (`homopolar` block) into
 * `HOMOPOLAR` (TS) and `power_gen::HomopolarConstants` (C++). Do not
 * re-literal SI numbers here.
 *
 * `bAxialT` used to be derived here as `min(0.55, SEG Br × 0.28)` = 0.414 T
 * while the C++ plant defaulted to 0.55 T; the classroom set is now the
 * C++ value on both sides (see the JSON block's comment).
 */
export { HOMOPOLAR };

export const DISC_RADIUS = HOMOPOLAR.discRadiusM;
const B_AXIAL = HOMOPOLAR.bAxialT;
const R_COIL = HOMOPOLAR.rOhm;
const L_COIL = HOMOPOLAR.lHenry;
const J_DISC = HOMOPOLAR.inertiaKgM2;
const B_DRAG = HOMOPOLAR.dragNmsPerRad;
const TAU_DRIVE_MAX = HOMOPOLAR.tauDriveMaxNm;

/**
 * Faraday disc EMF (uniform axial B, solid disc): ε = ½ B ω r².
 */
export function estimateHomopolarEmfV(omegaRadS: number, fieldT: number = B_AXIAL, radiusM: number = DISC_RADIUS): number {
  return 0.5 * fieldT * omegaRadS * radiusM * radiusM;
}

interface DiscInput {
  drive: number;
  fieldT: number;
}

const DISC_ODE = PLANT_ODE.homopolar;
const DISC_TOL = toleranceOf(DISC_ODE);
const HS = HomopolarState;

/**
 * The disc as an {@link OdePlant}: x = [ω, I] (generated `HomopolarState`
 * order). Mirrors `HomopolarPlant` in cpp/src/plant/homopolar_plant.cpp.
 */
export const HOMOPOLAR_PLANT: OdePlant<DiscInput> = {
  stateSize: DISC_ODE.state.length,
  derivs(_t, x, u, dx) {
    const omega = x[HS.omega];
    const current = x[HS.currentA];
    const omegaTarget = u.drive * HOMOPOLAR.rpmMax * (Math.PI / 30);
    const tauDrive = TAU_DRIVE_MAX * u.drive
      * (HOMOPOLAR.tauDriveBase
         + HOMOPOLAR.tauDriveSpan
           * Math.tanh((omegaTarget - omega) * HOMOPOLAR.tauDriveTanhGain));
    const emf = estimateHomopolarEmfV(omega, u.fieldT);
    const tauLoad = current * u.fieldT * DISC_RADIUS * 0.5;
    dx[HS.currentA] = (emf - R_COIL * current) / L_COIL;
    dx[HS.omega] = (tauDrive - tauLoad - B_DRAG * omega) / J_DISC;
  },
  // ω, I ≥ 0 after every step — the clamp both plants have always applied.
  constrain(x) {
    const o = Math.max(0, x[HS.omega]);
    const i = Math.max(0, x[HS.currentA]);
    const changed = o !== x[HS.omega] || i !== x[HS.currentA];
    x[HS.omega] = o;
    x[HS.currentA] = i;
    return changed;
  }
};

const discX = new Float64Array(DISC_ODE.state.length);
const discU: DiscInput = { drive: 0, fieldT: B_AXIAL };
const discStepper: StepperState = { h: 0, errOld: 1e-4 };

/**
 * One frame of the Faraday disc on the catalog integrator ("euler": one
 * explicit step per frame), or `state.integratorOverride`.
 *
 * @param drive 0..1 from speed slider
 */
export const stepHomopolarPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const B = state.homopolarFieldT ?? B_AXIAL;
  const x = discX;
  x[HS.omega] = state.homopolarOmega ?? 0;
  // `homopolarCurrentA` is the catalog telemetry key; `homopolarCurrent` is
  // an older alias the WASM bridge still fills (apply-wasm-plant.ts writes
  // both). This step used to *read* the alias and *write* only the catalog
  // key, so the loop current never fed back and the disc ran unloaded —
  // no back-EMF braking at all. Read the key, keep the alias in sync.
  x[HS.currentA] = state.homopolarCurrentA ?? state.homopolarCurrent ?? 0;
  discU.drive = drive;
  discU.fieldT = B;
  // The reported EMF is the one this step integrated from (start of step).
  const emf = estimateHomopolarEmfV(x[HS.omega], B);

  const method = integratorFor(DISC_ODE, state.integratorOverride);
  if (isAdaptive(method)) {
    discStepper.h = state.homopolarStepH ?? 0;
    discStepper.errOld = state.homopolarStepErrOld ?? 1e-4;
    addStats(odeStats, advanceAdaptive(method, HOMOPOLAR_PLANT, x, discU, dt, DISC_TOL, discStepper));
    state.homopolarStepH = discStepper.h;
    state.homopolarStepErrOld = discStepper.errOld;
  } else {
    addStats(odeStats, (method === 'rk4' ? rk4Fixed : eulerFixed)(HOMOPOLAR_PLANT, 0, dt, x, discU));
  }

  const omega = x[HS.omega];
  const current = x[HS.currentA];
  const rpm = omega * 30 / Math.PI;

  state.homopolarOmega = omega;
  state.homopolarAngle = (state.homopolarAngle ?? 0) + omega * dt;
  state.homopolarRpm = rpm;
  state.homopolarEmfV = emf;
  state.homopolarCurrentA = current;
  state.homopolarCurrent = current;
  state.homopolarFieldT = B;
  state.energyLevel = Math.min(1, drive * 0.45 + (rpm / HOMOPOLAR.rpmMax) * 0.55);
};

export function createHomopolarPhysicsState(): Partial<DevicePhysicsState> {
  return {
    homopolarOmega: 0,
    homopolarAngle: 0,
    homopolarRpm: 0,
    homopolarEmfV: 0,
    homopolarCurrentA: 0,
    homopolarFieldT: B_AXIAL,
    homopolarStepH: 0,
    homopolarStepErrOld: 1e-4,
    homopolarCurrent: 0
  };
}

export const HOMOPOLAR_REFERENCES = [
  {
    title: 'Experimental researches in electricity',
    authors: 'M. Faraday',
    year: 1831,
    note: 'First demonstration of electromagnetic induction — includes rotating disc experiments'
  },
  {
    title: 'The homopolar generator',
    authors: 'J. A. Wheeler, R. P. Feynman',
    year: 1967,
    note: 'Classic treatment of unipolar EMF and motional induction in a spinning conductor'
  },
  {
    title: 'Unipolar machines: steady-state and transient analysis',
    authors: 'H. D. Algie',
    year: 1989,
    note: 'Modern homopolar generator circuit models (L–R–back-EMF coupling)'
  }
];

const homopolarComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance, ctx) => {
  const spinN = (instance.physicsState?.homopolarRpm ?? 0) / HOMOPOLAR.rpmMax;
  return Math.min(1.0, spinN * 0.75 + ctx.speedNorm * 0.25);
};

export const homopolarGeneratorPlugin: DevicePlugin = {
  ...catalogIdentity('homopolar'),
  description: 'Quanta Magnetics — Homopolar Generator: rotating copper disc in an axial magnetic field. Brushed radial path produces EMF ∝ ω×B×r. Watch disc RPM, EMF, current proxy, and B-field in telemetry.',
  particleUniforms: (s) => [(s.homopolarRpm ?? 0) / 3600, Math.min(1, (s.homopolarEmfV ?? 0) / 2), s.homopolarAngle ?? 0, 0],
  seedParticle: (rand) => {
    const r = 0.2 + rand() * 0.9;
    const a = rand() * Math.PI * 2;
    return [Math.cos(a) * r, 0.14 + rand() * 0.06, Math.sin(a) * r];
  },
  loadDraw: () => import('./homopolar-generator-draw'),
  needsPhysicsState: true,
  wasmSkipsJsPhysics: true,
  defaults: {
    particleCount: 5500,
    color: [1.0, 0.72, 0.28],
    cameraOffset: [0, 3.2, 10]
  },
  references: HOMOPOLAR_REFERENCES,
  telemetrySchema: {
    homopolarRpm: { label: 'Disc RPM', unit: 'RPM', source: 'sim' },
    homopolarEmfV: { label: 'EMF (est.)', unit: 'V', source: 'fallback-physics' },
    homopolarCurrentA: { label: 'Disc current', unit: 'A', source: 'sim' },
    homopolarFieldT: { label: 'B-field (axial)', unit: 'T', source: 'sim' }
  },
  createPhysicsState: createHomopolarPhysicsState,
  stepPhysics: stepHomopolarPhysics,
  computeRawEnergy: homopolarComputeRawEnergy,
  wantsThermalHaze: true
};
