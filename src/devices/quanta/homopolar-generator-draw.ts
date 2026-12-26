/**
 * Homopolar generator — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant is homopolar-generator.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import type { DeviceDrawModule } from '../types';
import { DISC_RADIUS } from './homopolar-generator';

function yawQuat(angleRad: number): number[] {
  const half = angleRad * 0.5;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

function buildBaseInstances(): InstanceArray {
  const steel = [0.42, 0.44, 0.48];
  return [
    packInstance([0, -0.55, 0], 1, [0, 0, 0, 1], steel, 0.04),
    packInstance([0, -0.35, 0], 1, [0, 0, 0, 1], [0.32, 0.34, 0.38], 0.02)
  ];
}

function buildMagnetPoleInstances(): InstanceArray {
  const north = [0.18, 0.48, 0.92];
  const south = [0.88, 0.22, 0.18];
  return [
    packInstance([0, 0.42, 0], 17, [0, 0, 0, 1], north, 0.28),
    packInstance([0, -0.08, 0], 17, [0, 0, 0, 1], south, 0.22)
  ];
}

function buildBrushInstances(): InstanceArray {
  const brush = [0.62, 0.64, 0.68];
  const rim = DISC_RADIUS * 3.2;
  return [
    packInstance([rim * 0.02, 0.18, 0], 18, [0, 0, 0, 1], brush, 0.08),
    packInstance([0, 0.18, 0], 18, [0, 0, 0, 1], brush, 0.06),
    packInstance([rim, 0.18, 0], 18, [0, 0, 0, 1], brush, 0.1)
  ];
}

/** Rotating copper disc + axle; angle in radians about Y. */
function buildDiscInstances(angleRad = 0): InstanceArray {
  const copper = [0.86, 0.56, 0.24];
  const axle = [0.55, 0.58, 0.62];
  const rot = yawQuat(angleRad);
  return [
    packInstance([0, 0.16, 0], 16, rot, copper, 0.14),
    packInstance([0, 0.16, 0], 15, rot, axle, 0.05)
  ];
}

export function buildHomopolarMesh(angleRad = 0): { cylinders: () => InstanceArray } {
  return {
    cylinders: (): InstanceArray => [
      ...buildBaseInstances(),
      ...buildMagnetPoleInstances(),
      ...buildBrushInstances(),
      ...buildDiscInstances(angleRad)
    ]
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const currentGate = Math.pow(gate(energy, 0.18, 0.8), 1.25);
  const arcCount = Math.floor(budget * 0.38 * currentGate);
  const rim = 0.45;
  for (let i = 0; i < arcCount; i++) {
    const frac = i / Math.max(1, arcCount);
    const x = frac * rim;
    const y = 0.18 + Math.sin(time * 6 + i * 0.4) * 0.05;
    const z = Math.sin(frac * Math.PI * 2 + time * 2) * 0.08;
    pushParticle(x, y, z, 3.0 + Math.random());
  }
  return true;
};

const TAU = Math.PI * 2;

export function integrateHomopolar(
  p: { phase: number },
  idx: number,
  t: number,
  rpmN = 0,
  emfN = 0,
  discAngle = 0
): [number, number, number] {
  const phase = p.phase;
  const rFrac = ((idx * 0.618034 + phase * 0.37) % 1 + 1) % 1;
  const drift = ((phase + t * (0.12 + emfN * 0.35)) % 1 + 1) % 1;
  const r = (0.18 + 1.15 * drift * (0.35 + rFrac * 0.65));
  const theta = discAngle + phase * TAU + t * (0.4 + rpmN * 3.5) + idx * 0.011;
  const y = 0.16 + Math.sin(t * 4.0 + phase * 18.0) * 0.04 * (0.3 + emfN);
  return [Math.cos(theta) * r, y, Math.sin(theta) * r];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildHomopolarMesh(s?.homopolarAngle ?? 0);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateHomopolar({ phase }, idx, t, p[0], p[1], p[2]);
