/**
 * Magnetic levitation — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant is magnetic-levitation.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import {
  MATERIAL_QUANTA_COIL,
  MATERIAL_QUANTA_FLOATER,
  MATERIAL_QUANTA_FLOATER_POST,
  MATERIAL_STEEL_BASE
} from '../material-roles';
import { MAGLEV } from '../../../generated/physics-constants';
import type { DeviceDrawModule } from '../types';

/** Ring magnet segments in a simplified Halbach-like azimuthal pattern. */
function buildHalbachRingInstances(): InstanceArray {
  const segments = 12;
  const majorR = 2.8;
  const out: InstanceArray = [];
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    const x = Math.cos(angle) * majorR;
    const z = Math.sin(angle) * majorR;
    // Alternate pole colours + slight tilt for Halbach visual cue
    const isNorth = i % 2 === 0;
    const color = isNorth ? [0.15, 0.55, 0.95] : [0.85, 0.25, 0.2];
    const emissive = isNorth ? 0.35 : 0.22;
    const yaw = angle + Math.PI / 2;
    const rot = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    out.push(packInstance([x, 0.35, z], MATERIAL_QUANTA_COIL, rot, color, emissive));
  }
  return out;
}

function buildBaseInstances(): InstanceArray {
  const steel = [0.45, 0.48, 0.52];
  return [
    packInstance([0, -0.6, 0], MATERIAL_STEEL_BASE, [0, 0, 0, 1], steel, 0.04),
    packInstance([0, 0.05, 0], MATERIAL_STEEL_BASE, [0, 0, 0, 1], [0.35, 0.38, 0.42], 0.02)
  ];
}

/** Levitating disc + centre post (updated each frame via physics gap). */
function buildFloaterInstances(gapM: number = MAGLEV.gapInitialM): InstanceArray {
  const discColor = [0.72, 0.74, 0.78];
  const y = 0.55 + gapM;
  return [
    packInstance([0, y, 0], MATERIAL_QUANTA_FLOATER, [0, 0, 0, 1], discColor, 0.18),
    packInstance([0, y - 0.12, 0], MATERIAL_QUANTA_FLOATER_POST, [0, 0, 0, 1], [0.55, 0.58, 0.62], 0.08)
  ];
}

export function buildMagLevMesh(gapM: number = MAGLEV.gapInitialM): { cylinders: () => InstanceArray } {
  return {
    cylinders: (): InstanceArray => [
      ...buildBaseInstances(),
      ...buildHalbachRingInstances(),
      ...buildFloaterInstances(gapM)
    ]
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const fieldGate = Math.pow(gate(energy, 0.2, 0.75), 1.3);
  const gap = instance.physicsState?.maglevGap ?? MAGLEV.gapInitialM;
  const orbitCount = Math.floor(budget * 0.42 * fieldGate);
  for (let i = 0; i < orbitCount; i++) {
    const a = (i / Math.max(1, orbitCount)) * Math.PI * 2 + time * 1.2;
    const r = 1.0 + Math.random() * 2.0;
    const y = 0.55 + gap + Math.sin(time * 4 + i * 0.31) * 0.12;
    pushParticle(Math.cos(a) * r, y, Math.sin(a) * r, 3.0 + Math.random());
  }
  return true;
};

const TAU = Math.PI * 2;

export function integrateMagLev(
  p: { phase: number },
  idx: number,
  t: number,
  gap = 0.018,
  field = 0.5
): [number, number, number] {
  const phase = p.phase;
  const angle = phase * TAU + t * (0.7 + field * 0.5) + idx * 0.017;
  const r = 0.9 + ((idx * 0.131) % 1) * 2.0;
  const y = 0.55 + gap + Math.sin(t * 3.2 + phase * 11.0) * 0.07 * (0.4 + field);
  return [Math.cos(angle) * r, y, Math.sin(angle) * r];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildMagLevMesh(s?.maglevGap ?? MAGLEV.gapInitialM);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateMagLev({ phase }, idx, t, p[0], p[1]);
