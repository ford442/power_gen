/**
 * Lorentz rail sled — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant is lorentz-sled.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import {
  MATERIAL_STEEL_BASE,
  MATERIAL_STRUCTURAL,
  MATERIAL_COPPER,
  MATERIAL_QUANTA_COIL,
  MATERIAL_QUANTA_MAGNET
} from '../material-roles';
import type { DeviceDrawModule } from '../types';
import { LORENTZ } from './lorentz-sled';

const SIN45 = Math.SQRT1_2;

// The instance cylinder's long axis is +Y, so tipping it onto another axis
// needs a quarter turn about a *perpendicular* axis — a yaw about Y would
// leave it standing upright.

/** +Y → +X: quarter turn about Z (rails run along the track). */
const ALONG_X: number[] = [0, 0, SIN45, SIN45];

/** +Y → +Z: quarter turn about X (the armature bridges the rail gap). */
const ALONG_Z: number[] = [SIN45, 0, 0, SIN45];

/**
 * Scene layout, in device-local render units — deliberately separate from the
 * SI numbers in `LORENTZ`. The shared instance cylinder is r = 0.8, h = 2.5
 * (mesh-renderer `deviceCylinder`) and carries no per-instance scale, so a rail
 * is drawn as a chain of segments rather than one stretched primitive, and the
 * bench is laid out at a size that reads next to the other devices instead of
 * at 1 unit = 1 m. Particle paths (`posLorentzSled` in particle-compute.wgsl
 * and `integrateLorentzSled` below) use the same
 * numbers so the current packets track the rails they are drawn on.
 */
export const LORENTZ_SCENE = Object.freeze({
  railLenU: 12,       // total rail run along X
  railHalfGapU: 2.6,  // rail offset in ±Z
  segLenU: 2.4,       // one instance cylinder laid along X
  segments: 5         // segments per rail (segments × segLenU = railLenU)
});

/**
 * Base + two segmented rails + the sliding armature at its current position,
 * with a pole-piece pair standing in for the transverse bench field.
 *
 * @param posNorm  x / railLength, 0..1
 * @param currentNorm  |I| / iMax, 0..1 (rail + lead glow)
 * @param fieldNorm  B / fieldTMax, 0..1 (pole-piece glow)
 */
export function buildLorentzSledMesh(posNorm = 0, currentNorm = 0, fieldNorm = 0): { cylinders: () => InstanceArray } {
  const { railLenU, railHalfGapU, segLenU, segments } = LORENTZ_SCENE;
  const halfLen = railLenU * 0.5;
  const x = -halfLen + Math.max(0, Math.min(1, posNorm)) * railLenU;
  const railGlow = 0.04 + currentNorm * 0.55;
  const poleGlow = 0.04 + fieldNorm * 0.4;
  const copper = [0.85, 0.5, 0.2];

  return {
    cylinders: (): InstanceArray => {
      const out: InstanceArray = [];
      // Bench plinths under the track
      for (let i = 0; i < 3; i++) {
        const bx = -halfLen * 0.8 + (i / 2) * halfLen * 1.6;
        out.push(packInstance([bx, -3.0, 0], MATERIAL_STEEL_BASE, [0, 0, 0, 1], [0.4, 0.42, 0.46], 0.02));
      }
      // Two conducting rails, each a chain of segments laid along X
      for (const z of [railHalfGapU, -railHalfGapU]) {
        for (let i = 0; i < segments; i++) {
          const sx = -halfLen + (i + 0.5) * segLenU;
          out.push(packInstance([sx, 0, z], MATERIAL_COPPER, ALONG_X, copper, railGlow));
        }
      }
      // Sliding armature (the "sled") bridging the rails at x — three
      // segments, since one instance cylinder is shorter than the rail gap
      for (const az of [-railHalfGapU * 0.66, 0, railHalfGapU * 0.66]) {
        out.push(packInstance([x, 0.5, az], MATERIAL_STRUCTURAL, ALONG_Z, [0.72, 0.76, 0.82], 0.05 + currentNorm * 0.5));
      }
      // Pole pieces above / below the track — the transverse bench field B
      out.push(packInstance([0, 2.0, 0], MATERIAL_QUANTA_MAGNET, ALONG_X, [0.35, 0.55, 0.95], poleGlow));
      out.push(packInstance([0, -2.0, 0], MATERIAL_QUANTA_MAGNET, ALONG_X, [0.95, 0.4, 0.4], poleGlow));
      // Supply leads at the feed end
      out.push(packInstance([-halfLen - 1.0, 0, railHalfGapU], MATERIAL_QUANTA_COIL, [0, 0, 0, 1], [0.9, 0.7, 0.3], railGlow));
      out.push(packInstance([-halfLen - 1.0, 0, -railHalfGapU], MATERIAL_QUANTA_COIL, [0, 0, 0, 1], [0.3, 0.7, 0.9], railGlow));
      return out;
    }
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const flowGate = Math.pow(gate(energy, 0.05, 0.6), 1.1);
  const count = Math.floor(budget * 0.65 * flowGate);
  const s = instance.physicsState;
  const { railLenU, railHalfGapU } = LORENTZ_SCENE;
  const halfLen = railLenU * 0.5;
  const posNorm = (((s?.lorentzPositionM ?? 0) % LORENTZ.railLengthM) + LORENTZ.railLengthM)
    % LORENTZ.railLengthM / LORENTZ.railLengthM;
  const xSled = -halfLen + posNorm * railLenU;
  const iNorm = Math.min(1, Math.abs(s?.lorentzCurrentA ?? 0) / LORENTZ.iMaxA);
  const bNorm = Math.min(1, (s?.lorentzFieldT ?? 0) / LORENTZ.fieldTMax);
  // Current loop: out along the feed rail, across the armature, back along the
  // return rail (illustrative — not a per-particle Lorentz integrator).
  for (let k = 0; k < count; k++) {
    const u = ((k / Math.max(1, count)) + time * (0.25 + iNorm * 1.2)) % 1;
    let px: number;
    let pz: number;
    if ((k % 4) === 0) {
      px = xSled + Math.sin(time * 8 + k) * 0.12 * bNorm;
      pz = -railHalfGapU + u * (railHalfGapU * 2);
    } else if ((k & 1) === 0) {
      px = -halfLen + u * (xSled + halfLen);
      pz = -railHalfGapU;
    } else {
      px = xSled - u * (xSled + halfLen);
      pz = railHalfGapU;
    }
    pushParticle(px, Math.sin(time * 3 + k * 0.05) * 0.12, pz, 3.0 + Math.random());
  }
  return true;
};

/** Mirrors posLorentzSled in particle-compute.wgsl. */
export function integrateLorentzSled(
  p: { phase: number },
  idx: number,
  t: number,
  iN = 0,
  posN = 0,
  bN = 0
): [number, number, number] {
  const phase = p.phase;
  // 12 / 2.6 mirror LORENTZ_SCENE.railLenU / railHalfGapU in
  // devices/quanta/lorentz-sled.ts (device-local render units, not metres).
  const railLen = 12.0;
  const railHalf = 2.6;
  const xSled = -railLen * 0.5 + posN * railLen;
  const flow = (((t * (0.25 + iN * 1.2) + phase) % 1) + 1) % 1;
  const armature = idx % 4 === 0;
  let x: number;
  let z: number;
  if (armature) {
    x = xSled + Math.sin(t * 8.0 + phase * 30.0) * 0.12 * bN;
    z = -railHalf + flow * (railHalf * 2.0);
  } else if ((idx & 1) === 0) {
    x = -railLen * 0.5 + flow * (xSled + railLen * 0.5);
    z = -railHalf;
  } else {
    x = xSled - flow * (xSled + railLen * 0.5);
    z = railHalf;
  }
  const y = Math.sin(t * 3.0 + phase * 12.0 + idx * 0.05) * 0.12;
  return [x, y, z];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildLorentzSledMesh(
  ((s?.lorentzPositionM ?? 0) % LORENTZ.railLengthM) / LORENTZ.railLengthM,
  Math.min(1, Math.abs(s?.lorentzCurrentA ?? 0) / LORENTZ.iMaxA),
  Math.min(1, (s?.lorentzFieldT ?? 0) / LORENTZ.fieldTMax)
);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateLorentzSled({ phase }, idx, t, p[0], p[1], p[2]);
