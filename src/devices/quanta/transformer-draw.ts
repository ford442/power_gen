/**
 * Transformer — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant and the flux-line draw (part of the scene pass) are transformer.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import {
  MATERIAL_STEEL_BASE,
  MATERIAL_STRUCTURAL,
  MATERIAL_QUANTA_COIL,
  MATERIAL_COIL_FORMER
} from '../material-roles';
import type { DeviceDrawModule } from '../types';

function yawQuat(angleRad: number): number[] {
  const half = angleRad * 0.5;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

export function buildTransformerMesh(ipA = 0, isA = 0, fluxN = 0.3): { cylinders: () => InstanceArray } {
  const steel = [0.4, 0.42, 0.46];
  const copperP = [0.85, 0.5, 0.22];
  const copperS = [0.75, 0.55, 0.18];
  const ipGlow = Math.min(0.55, 0.06 + Math.abs(ipA) * 0.04);
  const isGlow = Math.min(0.55, 0.06 + Math.abs(isA) * 0.05);
  const coreGlow = 0.05 + fluxN * 0.35;
  return {
    cylinders: (): InstanceArray => [
      packInstance([0, -0.65, 0], MATERIAL_STEEL_BASE, [0, 0, 0, 1], steel, 0.03),
      // Laminated core limbs (visual)
      packInstance([-0.55, 0.2, 0], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.48, 0.5, 0.54], coreGlow),
      packInstance([0.55, 0.2, 0], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.48, 0.5, 0.54], coreGlow),
      packInstance([0, 0.75, 0], MATERIAL_STRUCTURAL, yawQuat(Math.PI / 2), [0.45, 0.47, 0.5], coreGlow * 0.9),
      packInstance([0, -0.25, 0], MATERIAL_STRUCTURAL, yawQuat(Math.PI / 2), [0.45, 0.47, 0.5], coreGlow * 0.8),
      // Primary winding (left limb)
      packInstance([-0.55, 0.15, 0], MATERIAL_QUANTA_COIL, [0, 0, 0, 1], copperP, ipGlow),
      packInstance([-0.55, 0.32, 0], MATERIAL_COIL_FORMER, [0, 0, 0, 1], copperP, ipGlow * 0.85),
      // Secondary winding (right limb)
      packInstance([0.55, 0.15, 0], MATERIAL_QUANTA_COIL, [0, 0, 0, 1], copperS, isGlow),
      packInstance([0.55, 0.28, 0], MATERIAL_COIL_FORMER, [0, 0, 0, 1], copperS, isGlow * 0.85),
      // Load resistor can
      packInstance([1.35, 0.05, 0], MATERIAL_STEEL_BASE, [0, 0, 0, 1], [0.25, 0.3, 0.55], 0.08 + isGlow * 0.3)
    ]
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const fluxGate = Math.pow(gate(energy, 0.15, 0.7), 1.25);
  const count = Math.floor(budget * 0.4 * fluxGate);
  const ip = instance.physicsState?.transformerIpA ?? 0;
  const is = instance.physicsState?.transformerIsA ?? 0;
  for (let i = 0; i < count; i++) {
    // Primary current sense (left) → flux bridge → secondary (right)
    const u = (i / Math.max(1, count) + time * (0.3 + Math.abs(ip) * 0.05)) % 1;
    let x;
    let y;
    let z;
    if (u < 0.35) {
      const a = u / 0.35 * Math.PI * 2;
      x = -0.55 + Math.cos(a) * 0.25;
      y = 0.15 + Math.sin(a) * 0.2;
      z = Math.sin(a * 2) * 0.12;
    } else if (u < 0.65) {
      const tt = (u - 0.35) / 0.3;
      x = -0.55 + tt * 1.1;
      y = 0.55 + Math.sin(time * 4 + i) * 0.05 * Math.abs(is);
      z = 0;
    } else {
      const a = ((u - 0.65) / 0.35) * Math.PI * 2;
      x = 0.55 + Math.cos(a) * 0.22;
      y = 0.15 + Math.sin(a) * 0.18;
      z = Math.sin(a * 2 + 1) * 0.1;
    }
    pushParticle(x, y, z, 3.0 + Math.random());
  }
  return true;
};

const TAU = Math.PI * 2;

export function integrateTransformer(
  p: { phase: number },
  idx: number,
  t: number,
  ipN = 0.3,
  isN = 0.3,
  fluxN = 0.3
): [number, number, number] {
  const phase = p.phase;
  const u = (((phase + t * (0.25 + ipN * 0.35 + isN * 0.25)) % 1) + 1) % 1;
  if (u < 0.35) {
    const a = (u / 0.35) * TAU + t * (1.0 + ipN);
    return [-0.55 + Math.cos(a) * 0.28, 0.15 + Math.sin(a) * 0.22, Math.sin(a * 2.0) * 0.1];
  }
  if (u < 0.65) {
    const s = (u - 0.35) / 0.3;
    return [-0.55 + s * 1.1, 0.55 + Math.sin(t * 3.5 + phase * 8.0) * 0.06 * fluxN, 0];
  }
  const a = ((u - 0.65) / 0.35) * TAU + t * (1.2 + isN);
  return [0.55 + Math.cos(a) * 0.24, 0.15 + Math.sin(a) * 0.2, Math.sin(a * 2.0 + 1.0) * 0.1];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildTransformerMesh(
  s?.transformerIpA ?? 0,
  s?.transformerIsA ?? 0,
  s?.transformerFluxN ?? 0.3
);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateTransformer({ phase }, idx, t, p[0], p[1], p[2]);
