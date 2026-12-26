/**
 * Van de Graaff generator — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant is van-de-graaff.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import {
  MATERIAL_STEEL_BASE,
  MATERIAL_STRUCTURAL,
  MATERIAL_QUANTA_FLOATER,
  MATERIAL_QUANTA_BRUSH
} from '../material-roles';
import { VDG } from '../../../generated/physics-constants';
import type { DeviceDrawModule } from '../types';
import { VDG_V_BREAK } from './van-de-graaff';

function yawQuat(angleRad: number): number[] {
  const half = angleRad * 0.5;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

/**
 * Column + belt + sphere. `sparkGlow` (0..1) brightens the discharge
 * electrode right after a spark; `chargeNorm` (0..1, V/V_break) tints the
 * sphere.
 */
export function buildVdgMesh(chargeNorm = 0, sparkGlow = 0): { cylinders: () => InstanceArray } {
  const steel = [0.42, 0.44, 0.48];
  const belt = [0.15, 0.15, 0.17];
  const sphereColor = [0.75, 0.8, 0.86];
  const sphereGlow = 0.05 + chargeNorm * 0.5;
  const h = VDG.columnHeightM;
  return {
    cylinders: (): InstanceArray => [
      // Base + insulating column
      packInstance([0, -0.55, 0], MATERIAL_STEEL_BASE, [0, 0, 0, 1], steel, 0.03),
      packInstance([0, -0.55 + h * 0.5, 0], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.85, 0.82, 0.7], 0.02),
      // Belt loop (two vertical runs, visual only)
      packInstance([0.09, -0.2, 0], MATERIAL_QUANTA_BRUSH, [0, 0, 0, 1], belt, 0.04),
      packInstance([-0.09, -0.2, 0], MATERIAL_QUANTA_BRUSH, [0, 0, 0, 1], belt, 0.04),
      // Sphere terminal atop the column
      packInstance([0, h * 0.55, 0], MATERIAL_QUANTA_FLOATER, [0, 0, 0, 1], sphereColor, sphereGlow),
      // Discharge electrode, offset by the spark-gap distance
      packInstance([VDG.gapM * 3 + 0.18, h * 0.55, 0], MATERIAL_STEEL_BASE, yawQuat(Math.PI / 2),
        [0.6, 0.62, 0.66], 0.04 + sparkGlow * 0.9)
    ]
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const beltGate = Math.pow(gate(energy, 0.05, 0.6), 1.1);
  const beltCount = Math.floor(budget * 0.55 * beltGate);
  const h = VDG.columnHeightM;
  // Charge packets riding the belt loop (visual — not a real Coulomb-force sim).
  for (let i = 0; i < beltCount; i++) {
    const u = (i / Math.max(1, beltCount) + time * 0.6) % 1;
    const y = -0.55 + u * (h * 0.55 + 0.55);
    const side = i % 2 === 0 ? 0.09 : -0.09;
    pushParticle(side, y, 0, 3.0 + Math.random());
  }
  const sparkTimer = instance.physicsState?.vdgSparkTimer ?? 0;
  if (sparkTimer > 0) {
    const sparkGlow = sparkTimer / VDG.sparkDurS;
    const sparkCount = Math.floor(budget * 0.35 * sparkGlow);
    const x0 = 0.18;
    const x1 = VDG.gapM * 3 + 0.18;
    for (let i = 0; i < sparkCount; i++) {
      const t = Math.random();
      const jitter = (Math.random() - 0.5) * 0.05;
      pushParticle(x0 + (x1 - x0) * t, h * 0.55 + jitter, jitter, 4.0 + Math.random() * 2);
    }
  }
  return true;
};

/** Mirrors posVdg in particle-compute.wgsl. */
export function integrateVdg(
  p: { phase: number },
  idx: number,
  t: number,
  chargeN = 0,
  sparkGlow = 0
): [number, number, number] {
  const phase = p.phase;
  const side = (idx & 1) === 1 ? 1 : -1;
  const topY = 1.13;
  const botY = -0.55;
  const cycleT = (((t * (0.4 + chargeN * 0.3) + phase) % 1) + 1) % 1;
  const y = botY + (topY - botY) * cycleT;
  const jitter = Math.sin(t * 6.0 + phase * 20.0) * 0.02;
  let x = side * 0.09 + jitter;
  let z = jitter * 0.5;
  if (cycleT > 0.92) {
    const burst = sparkGlow * Math.sin(phase * 53.0 + t * 15.0);
    x += burst * 0.5;
    z += burst * 0.3;
  }
  return [x, y, z];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildVdgMesh(
  Math.min(1, (s?.vdgVoltage ?? 0) / VDG_V_BREAK),
  Math.min(1, (s?.vdgSparkTimer ?? 0) / VDG.sparkDurS)
);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateVdg({ phase }, idx, t, p[0], p[1]);
