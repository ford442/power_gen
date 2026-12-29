/**
 * The SEG roller plant — the TypeScript half of the one drive / drag law
 * (docs/PHYSICS_CONSTANTS.md → SEG drive law). The C++ half is
 * cpp/src/plant/seg_rotor.h; `test:golden` and `seg-plant.test.mjs` hold the
 * two to each other. Change them together.
 *
 *   dw/dt = (drive·field − drag(w)) / (heft·T),  drag(w) = k(w)·w
 *
 * `w` (`segOmega`) is the inner ring's speed over 3000 rpm. The drag factor is
 * taken at the old speed and applied to the new one, so a step can neither
 * overshoot zero nor add speed: with the drive off w only falls.
 */
import { SEG_DRIVE } from '../../generated/physics-constants';

/** What the plant reads and writes on a device's `physicsState`. */
export interface SegPlantState {
  segOmega: number;
  segPhase: number;
  corona: number;
  energyLevel: number;
  magneticFieldStrength: number;
  /** Pickup load resistor, ohm (the operator's load slider). */
  segLoadOhm: number;
}

/** Drive multiplier of the excitation slider (0..1). */
export const segFieldGain = (excitation: number): number => SEG_DRIVE.fieldBase + SEG_DRIVE.fieldSpan * excitation;

/** Eddy + viscous drag per unit speed, in units of full drive. */
export const segDragFactor = (w: number): number => SEG_DRIVE.eddyK / (1 + w / SEG_DRIVE.eddySpeedArm) + SEG_DRIVE.viscK;

/** The drawn corona for a speed: 0 below `coronaStart`, full `coronaSpan` above it. */
export const segCorona = (w: number): number => Math.max(0, Math.min(1, (w - SEG_DRIVE.coronaStart) / SEG_DRIVE.coronaSpan));

/** Equal substeps no longer than `substepS`; the margin absorbs a float32 dt. */
export const segSubsteps = (dt: number): number => Math.max(1, Math.ceil(dt / SEG_DRIVE.substepS - 1e-4));

/** Step the SEG plant over `dt` seconds at `drive` 0..1. */
export function stepSegPlant(state: SegPlantState, dt: number, drive: number): void {
  const n = segSubsteps(dt);
  const gain = dt / n / (SEG_DRIVE.heft * SEG_DRIVE.timeScaleS);
  const field = segFieldGain(state.magneticFieldStrength);
  let w = Math.max(0, state.segOmega);
  for (let i = 0; i < n; i++) w = (w + gain * drive * field) / (1 + gain * segDragFactor(w));
  state.segOmega = w;
  state.corona = segCorona(w) * field;
  state.energyLevel = w;
}

/**
 * `SegState` (cpp/src/plant/seg_rotor.h) as floats, in order: what crosses to
 * the C++ plant before a step and back after it. `seg-plant.test.mjs` checks
 * it against the catalog's `state` block. `segPhase` is sent, not read back:
 * the session integrates it (src/seg-kinematics.ts).
 */
export const SEG_STATE_KEYS = ['segOmega', 'corona', 'energyLevel', 'magneticFieldStrength', 'segLoadOhm', 'segPhase'] as const;

export const SEG_STATE_FLOATS = SEG_STATE_KEYS.length;

export function writeSegState(state: SegPlantState, out: Float32Array): void {
  SEG_STATE_KEYS.forEach((key, i) => { out[i] = state[key]; });
}

export function readSegState(state: SegPlantState, from: Float32Array): void {
  SEG_STATE_KEYS.forEach((key, i) => { if (key !== 'segPhase') state[key] = from[i]; });
}
