/**
 * Readings of the SEG roller plant's magnetic hold: per ring, the pull, what
 * the speed needs and where it lets go; for the whole rotor, where the drive
 * power goes. All of it follows from the plant state (seg-roller-plant.ts), so
 * a rewound or restored lab reads right too. For lazy chunks and tests.
 */
import { SEG_DRIVE, SEG_HOLD } from '../../generated/physics-constants';
import type { SegForceRing } from '../../generated/seg-forces';
import {
  segDragFactor, segDriveForce, segFieldGain, segForceLayout, segInertia, segPickupVolts, segPull, segRefSpeed,
  type SegPlantState
} from './seg-roller-plant';

/**
 *  held      the magnets press the rollers onto the spacer, and they roll
 *  slipping  pressed on, but friction cannot turn them as fast as they orbit
 *  released  the speed needs more than the magnets give: only the cage keeps them
 */
export type SegHoldState = 'held' | 'slipping' | 'released';

export interface SegRingHold {
  status: SegHoldState;
  /** Per roller, N: toward its own ring alone, from all rings, and what the orbit needs. */
  ownPullN: number;
  pullN: number;
  neededN: number;
  /** pullN − neededN: what presses the roller on; negative = beyond the hold. */
  marginN: number;
  /** Orbit speed of this ring now, and where it lets go, rpm. 0 = the magnets never hold it. */
  rpm: number;
  releaseRpm: number;
  /** The same in `segOmega`, which all rings share: the ring with the lowest lets go first, whatever its rpm. */
  releaseOmega: number;
  outM: number;
  upM: number;
}

const RPM = 30 / Math.PI;
/** Speed difference, m/s, below which a roller counts as rolling. */
const SLIP_MS = 1e-3;

/** Largest orbit rate, rad/s, at which `pull` holds a roller: √(F / (m·R)). */
export const segReleaseRate = (r: Pick<SegForceRing, 'massKg' | 'orbitM'>, pull: number): number =>
  Math.sqrt(Math.max(0, pull) / (r.massKg * r.orbitM));

export function segRingHolds(s: SegPlantState): SegRingHold[] {
  const layout = segForceLayout(s.segLayoutIndex);
  const v = s.segOmega * segRefSpeed(layout);
  return layout.rings.map((r, i) => {
    // Where a roller on its spacer lets go, wherever it is now.
    const release = segReleaseRate(r, segPull(r, s.segPolarity, 0, 0));
    const pullN = segPull(r, s.segPolarity, s.segOutM[i], s.segUpM[i]);
    const neededN = r.massKg * v * v / r.orbitM;
    const slip = Math.abs(s.segSpin[i] - s.segOmega) * segRefSpeed(layout);
    return {
      status: s.segOutM[i] > 0 || neededN > pullN ? 'released' : slip > SLIP_MS ? 'slipping' : 'held',
      ownPullN: r.ownPullN,
      pullN,
      neededN,
      marginN: pullN - neededN,
      rpm: v / r.orbitM * RPM,
      releaseRpm: release * RPM,
      releaseOmega: release * r.orbitM / segRefSpeed(layout),
      outM: s.segOutM[i],
      upM: s.segUpM[i]
    };
  });
}

/** The speed (`segOmega`) at which the first ring lets go. */
export const segReleaseOmega = (s: SegPlantState): number => Math.min(...segRingHolds(s).map((h) => h.releaseOmega));

/** Drive setting that settles at speed `w` (losses other than drag are small and left out). */
export const segDriveFor = (w: number, excitation: number): number => segDragFactor(w) * w / segFieldGain(excitation);

/** Energy of the rotor, J: orbit, spin, radial and vertical motion, magnets, height. */
export function segEnergy(s: SegPlantState): number {
  const layout = segForceLayout(s.segLayoutIndex);
  const vRef = segRefSpeed(layout);
  const orbit = segInertia(layout, s.segOutM) * (s.segOmega * vRef) ** 2 / 2;
  return layout.rings.reduce((sum, r, i) => {
    const x = s.segOutM[i];
    const z = s.segUpM[i];
    const [a0, a1, a2, b0, b1] = r.even.map((e, k) => e - (s.segPolarity < 0 ? -1 : 1) * r.odd[k]);
    const magnets = x * (a0 + x * (a1 / 2 + x * a2 / 3)) + z * z * (b0 + b1 * x);
    const motion = r.massKg * (s.segOutMs[i] ** 2 + s.segUpMs[i] ** 2 + r.spinInertiaRatio * (s.segSpin[i] * vRef) ** 2) / 2;
    return sum + r.count * (motion + magnets + r.massKg * SEG_HOLD.gravityMs2 * z);
  }, orbit);
}

export interface SegPowers {
  /** Work of the drive on the rollers, W. */
  driveW: number;
  /** To the pickup load, W: the operator's own gauge. */
  electricalW: number;
  /** Eddy and viscous drag; rolling and bearings; rollers slipping on the spacer, W. */
  dragW: number;
  rollingW: number;
  slipW: number;
  /** What is left speeds the rotor up; negative while it coasts down. */
  storedW: number;
}

/** Where the drive power goes right now. The test integrates these against {@link segEnergy}. */
export function segPowers(s: SegPlantState, drive: number): SegPowers {
  const layout = segForceLayout(s.segLayoutIndex);
  const vRef = segRefSpeed(layout);
  const v = s.segOmega * vRef;
  const full = segDriveForce(layout);
  const driveW = full * drive * segFieldGain(s.magneticFieldStrength) * v;
  const electricalW = s.segLoadOhm > 0 ? segPickupVolts(s.segOmega, s.magneticFieldStrength) ** 2 / s.segLoadOhm : 0;
  const dragW = full * segDragFactor(s.segOmega) * s.segOmega * v;
  let rollingW = 0;
  let slipW = 0;
  segRingHolds(s).forEach((ring, i) => {
    const r = layout.rings[i];
    const rim = s.segSpin[i] * vRef;
    const press = ring.outM > 0 ? 0 : Math.max(0, ring.marginN);
    rollingW += r.count * (SEG_HOLD.rollingC * press + SEG_HOLD.bearingMu * r.massKg * SEG_HOLD.gravityMs2) * rim;
    if (ring.status === 'slipping') slipW += r.count * SEG_HOLD.gripMu * press * Math.abs(v - rim);
  });
  return { driveW, electricalW, dragW, rollingW, slipW, storedW: driveW - electricalW - dragW - rollingW - slipW };
}

/** Inner-ring gauge rpm for a normalised speed. */
export const segGaugeRpm = (w: number): number => w * SEG_DRIVE.omegaRefRpm;
