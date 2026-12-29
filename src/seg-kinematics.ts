// ============================================================================
// SEG roller kinematics — the one place a roller's angle comes from
// ============================================================================
// Every consumer (seg-roller-compute.wgsl, the WebGL2 roller draw, the field
// sources, the plan view, the coil pickup) derives roller positions from one
// number: the session's SEG phase, integrated as  phase += Ω·dt  by
// LabSession.stepPlants on the simulation clock. Nothing multiplies elapsed
// time by a speed: that made every roller jump when the drive changed, and a
// per-roller speed wobble applied the same way let neighbours drift into each
// other. A ring's rollers share one orbit angle, so their spacing never changes.
//
//   ring orbit angle   φ_i = phase × ring.speed
//   roller angle       a   = 2π·k/N + 0.22·ringIndex + φ_i      (x = cos a, z = sin a)
//   roller spin        θ   = a × R/r + slip_i                   (about −Y, see below)
//
// Spin: a roller of radius r whose centre orbits at R, rolling without slip
// round the outside of the fixed stator ring (radius R − r), turns R/r times
// per orbit in the inertial frame, the same way it orbits. The plant says how
// far a ring is from that: friction on the assumed spacer turns the rollers
// while the magnets press them on, and nothing does once they let go
// (src/physics/seg-roller-plant.ts, docs/SEG_GEOMETRY.md → Magnetic hold).
//
// Increasing `a` runs x → z, which is a rotation about −Y in this scene, so
// the spin quaternion is (0, −sin(θ/2), 0, cos(θ/2)).
// ============================================================================

import type { SegLayout, SegLayoutRing } from './devices/types';
import { segForceLayout, type SegPlantState } from './physics/seg-roller-plant';
import { SEG_DRIVE } from '../generated/physics-constants';

/** Phase rate, rad/s, at segOmega = 1. A ring orbits at this × ring.speed. */
export const SEG_PHASE_RATE = SEG_DRIVE.phaseRate;

/** `SegLayoutRing.speed` of the inner ring; the others turn slower as 1/R. */
export const SEG_INNER_RING_SPEED = 2;

/** Angular offset between successive rings' first rollers, rad. */
export const SEG_RING_STAGGER = 0.22;

const TAU = Math.PI * 2;

/** dφ/dt of the SEG phase for a normalised rotor speed. A stopped SEG does not creep. */
export function segPhaseRate(segOmega: number): number {
  return SEG_PHASE_RATE * (Number.isFinite(segOmega) ? Math.max(0, segOmega) : 0);
}

/** One explicit step of the phase: the only integration of roller motion. */
export function advanceSegPhase(phase: number, segOmega: number, dt: number): number {
  return dt > 0 ? phase + segPhaseRate(segOmega) * dt : phase;
}

/**
 * One step of how far each ring's rollers have turned beyond no-slip, rad, at
 * the drawn rate: the plant's spin (`segSpin`) against its orbit speed.
 */
export function advanceSegSlipPhase(slip: number[], plant: Pick<SegPlantState, 'segOmega' | 'segSpin' | 'segLayoutIndex'>, dt: number): void {
  const { rings } = segForceLayout(plant.segLayoutIndex);
  rings.forEach((r, i) => {
    const rate = SEG_PHASE_RATE * SEG_INNER_RING_SPEED * (rings[0].orbitM / r.rollerM);
    slip[i] = (slip[i] + rate * (plant.segSpin[i] - plant.segOmega) * dt) % TAU;
  });
}

/** Orbit angle of a ring's rollers for a phase (not wrapped). */
export function ringOrbitAngle(ring: Pick<SegLayoutRing, 'speed'>, phase: number): number {
  return phase * ring.speed;
}

/** Roller k's angle at phase 0. */
export function rollerBaseAngle(ring: Pick<SegLayoutRing, 'count' | 'index'>, k: number): number {
  return (k / ring.count) * TAU + ring.index * SEG_RING_STAGGER;
}

/** Spin turns per orbit under no-slip: R/r. */
export function rollerSpinRatio(ring: Pick<SegLayoutRing, 'orbitRadiusM' | 'rollerRadiusM'>): number {
  return ring.orbitRadiusM / Math.max(ring.rollerRadiusM, 1e-6);
}

/** Roller spin angle θ under no-slip, for its orbit angle `a` (base + ring orbit). */
export function rollerSpinAngle(ring: Pick<SegLayoutRing, 'orbitRadiusM' | 'rollerRadiusM'>, angle: number): number {
  return angle * rollerSpinRatio(ring);
}

/** Quaternion of a rotation by `theta` about −Y (the way the rollers orbit). */
export function spinQuaternion(theta: number): [number, number, number, number] {
  const half = theta / 2;
  return [0, -Math.sin(half), 0, Math.cos(half)];
}

function wrap(a: number): number {
  const w = a % TAU;
  return w < 0 ? w + TAU : w;
}

/**
 * Per-ring angles for a GPU: [orbit0..2, 0, spin0..2, 0], each wrapped to
 * [0, 2π) in double precision so an f32 shader stays exact after hours.
 * `spin` is the ring's orbit angle × R/r plus its slip; a roller adds its own base angle × R/r.
 */
export function packRingPhases(
  phase: number, layout: SegLayout | null | undefined, out: Float32Array, offset = 0, slip: readonly number[] = NO_SLIP
): Float32Array {
  for (let i = 0; i < 4; i++) {
    const ring = layout?.rings[i];
    const orbit = ring ? ringOrbitAngle(ring, phase) : 0;
    out[offset + i] = wrap(orbit);
    out[offset + 4 + i] = ring ? wrap(rollerSpinAngle(ring, orbit) + (slip[i] ?? 0)) : 0;
  }
  return out;
}

/**
 * Normalised tangential speed of a ring's rollers: 1 for the inner ring at
 * segOmega = 1. What a pickup coil's EMF scales with.
 */
export function ringSpeedNorm(ring: SegLayoutRing, layout: SegLayout, segOmega: number): number {
  const ref = layout.rings[0];
  if (!ref) return 0;
  const v = ring.speed * ring.orbitRadiusM;
  const vRef = ref.speed * ref.orbitRadiusM;
  return vRef > 0 ? (v / vRef) * Math.max(0, segOmega) : 0;
}

/** What a SEG view needs from its visualizer to know the roller phase. */
export interface SegPhaseSource {
  segPhase?: number;
  /** Per ring, how far the spin has run from no-slip, rad (`physics.segSlipPhase`). */
  segSlipPhase?: readonly number[];
  hardwareBridge?: {
    isConnected?: boolean;
    mirrorEnabled?: boolean;
    twinMode?: string;
    actualPhase?: number;
  } | null;
}

/**
 * The phase a view draws: the session's, or — while a connected rig is
 * mirrored or runs closed loop — the rig's own rotor angle.
 */
export function displaySegPhase(v: SegPhaseSource | null | undefined): number {
  return showsRig(v) ? (v!.hardwareBridge!.actualPhase as number) * Math.PI / 180 : v?.segPhase ?? 0;
}

const NO_SLIP: readonly number[] = [0, 0, 0];

/** Slip that goes with {@link displaySegPhase}; a rig reports no roller spin, so its rollers are drawn rolling. */
export function displaySegSlip(v: SegPhaseSource | null | undefined): readonly number[] {
  return (showsRig(v) ? null : v?.segSlipPhase) ?? NO_SLIP;
}

function showsRig(v: SegPhaseSource | null | undefined): boolean {
  const hw = v?.hardwareBridge;
  return !!hw?.isConnected && !!(hw.mirrorEnabled || hw.twinMode === 'closed') && Number.isFinite(hw.actualPhase);
}
