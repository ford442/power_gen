/**
 * Hall-effect bench — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant is hall-effect.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import {
  MATERIAL_STEEL_BASE,
  MATERIAL_STRUCTURAL,
  MATERIAL_QUANTA_COIL,
  MATERIAL_QUANTA_BRUSH
} from '../material-roles';
import { HALL } from '../../../generated/physics-constants';
import type { DeviceDrawModule } from '../types';

/** Strip + current leads + a probe pair reading the transverse Hall voltage. */
export function buildHallMesh(currentNorm = 0, fieldNorm = 0): { cylinders: () => InstanceArray } {
  const strip = [0.55, 0.58, 0.62];
  const leadGlow = 0.05 + currentNorm * 0.5;
  const probeGlow = 0.05 + fieldNorm * 0.4;
  const L = HALL.stripLengthM;
  const w = HALL.stripWidthM;
  return {
    cylinders: (): InstanceArray => [
      packInstance([0, -0.35, 0], MATERIAL_STEEL_BASE, [0, 0, 0, 1], [0.4, 0.42, 0.46], 0.03),
      // Conducting strip, laid along X
      packInstance([0, 0, 0], MATERIAL_STRUCTURAL, [0, 0.7071, 0, 0.7071], strip, 0.04),
      // Current leads at each end
      packInstance([-L * 0.5 - 0.06, 0, 0], MATERIAL_QUANTA_COIL, [0, 0, 0, 1], [0.85, 0.55, 0.2], leadGlow),
      packInstance([L * 0.5 + 0.06, 0, 0], MATERIAL_QUANTA_COIL, [0, 0, 0, 1], [0.85, 0.55, 0.2], leadGlow),
      // Hall-voltage probe pair, perpendicular to the strip (Z axis)
      packInstance([0, 0, w * 0.5 + 0.05], MATERIAL_QUANTA_BRUSH, [0, 0, 0, 1], [0.3, 0.75, 0.95], probeGlow),
      packInstance([0, 0, -w * 0.5 - 0.05], MATERIAL_QUANTA_BRUSH, [0, 0, 0, 1], [0.3, 0.75, 0.95], probeGlow)
    ]
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const flowGate = Math.pow(gate(energy, 0.05, 0.6), 1.1);
  const count = Math.floor(budget * 0.6 * flowGate);
  const L = HALL.stripLengthM;
  const w = HALL.stripWidthM;
  const fieldT = instance.physicsState?.hallFieldT ?? 0;
  const deflect = Math.min(1, fieldT / HALL.bMaxT);
  // Carriers drifting along the strip, visually deflected toward one edge
  // by the field (illustrative — not a real per-particle Lorentz integrator).
  for (let i = 0; i < count; i++) {
    const u = (i / Math.max(1, count) + time * 0.5) % 1;
    const x = -L * 0.5 + u * L;
    const z = (u - 0.5) * w * deflect;
    pushParticle(x, Math.sin(time * 3 + i) * 0.02, z, 3.0 + Math.random());
  }
  return true;
};

/** Mirrors posHall in particle-compute.wgsl. */
export function integrateHall(
  p: { phase: number },
  idx: number,
  t: number,
  iN = 0,
  bN = 0
): [number, number, number] {
  const phase = p.phase;
  const stripL = 0.5;
  const stripW = 0.08;
  const cycleT = (((t * (0.3 + iN * 0.6) + phase) % 1) + 1) % 1;
  const x = -stripL * 0.5 + stripL * cycleT;
  const z = ((((idx * 0.271) % 1) + 1) % 1 - 0.5) * stripW * (1.0 - bN * 0.6) + bN * stripW * 0.5;
  const y = Math.sin(t * 3.0 + phase * 12.0 + idx * 0.05) * 0.02;
  return [x, y, z];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildHallMesh(
  Math.min(1, (s?.hallCurrent ?? 0) / HALL.iMaxA),
  Math.min(1, (s?.hallFieldT ?? 0) / HALL.bMaxT)
);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateHall({ phase }, idx, t, p[0], p[1]);
