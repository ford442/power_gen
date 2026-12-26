/**
 * Pulse coil — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant, scope trace and FDTD slice placement are pulse-coil.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import type { DeviceDrawModule } from '../types';
import { PULSE_COIL } from './pulse-coil';

function yawQuat(angleRad: number): number[] {
  const half = angleRad * 0.5;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

function buildBaseInstances(): InstanceArray {
  const steel = [0.4, 0.42, 0.46];
  return [
    packInstance([0, -0.55, 0], 1, [0, 0, 0, 1], steel, 0.04),
    packInstance([0, -0.28, 0], 1, [0, 0, 0, 1], [0.32, 0.34, 0.38], 0.03)
  ];
}

/** Multi-turn coil stack (visual only — physics uses lumped L, R, N). */
function buildCoilInstances(currentA = 0): InstanceArray {
  const copper = [0.82, 0.52, 0.2];
  const glow = Math.min(0.55, 0.08 + Math.abs(currentA) * 0.012);
  const out: InstanceArray = [];
  const layers = 5;
  for (let i = 0; i < layers; i++) {
    const y = 0.05 + i * 0.07;
    out.push(packInstance([0, y, 0], 14, [0, 0, 0, 1], copper, glow));
  }
  // Vertical posts
  out.push(packInstance([0.55, 0.2, 0], 15, [0, 0, 0, 1], [0.5, 0.52, 0.56], 0.06));
  out.push(packInstance([-0.55, 0.2, 0], 15, [0, 0, 0, 1], [0.5, 0.52, 0.56], 0.06));
  return out;
}

/** Capacitor bank visual (two cans). */
function buildCapBankInstances(vNorm = 0): InstanceArray {
  const blue = [0.2, 0.45, 0.85];
  const emissive = 0.05 + vNorm * 0.35;
  return [
    packInstance([0.95, 0.15, 0.35], 17, [0, 0, 0, 1], blue, emissive),
    packInstance([0.95, 0.15, -0.35], 17, [0, 0, 0, 1], blue, emissive)
  ];
}

/**
 * Soft-iron armature slug on the coil axis; travelM is distance from rest
 * toward the coil (0 = far, max = near bore).
 */
function buildArmatureInstances(travelM = 0): InstanceArray {
  const iron = [0.55, 0.58, 0.62];
  const max = PULSE_COIL.armatureTravelMaxM;
  const frac = Math.max(0, Math.min(1, travelM / max));
  const y = 0.95 - frac * 0.55;
  return [
    packInstance([0, y, 0], 15, [0, 0, 0, 1], iron, 0.12 + frac * 0.2),
    packInstance([0, y + 0.18, 0], 16, yawQuat(0), [0.7, 0.72, 0.75], 0.08)
  ];
}

export function buildPulseCoilMesh(travelM = 0, currentA = 0, vCap = 0): { cylinders: () => InstanceArray } {
  const vNorm = Math.min(1, Math.abs(vCap) / PULSE_COIL.vChargeMax);
  return {
    cylinders: (): InstanceArray => [
      ...buildBaseInstances(),
      ...buildCoilInstances(currentA),
      ...buildCapBankInstances(vNorm),
      ...buildArmatureInstances(travelM)
    ]
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const pulseGate = Math.pow(gate(energy, 0.12, 0.7), 1.15);
  const burstCount = Math.floor(budget * 0.4 * pulseGate);
  const travel = instance.physicsState?.pulseCoilArmatureM ?? 0;
  for (let i = 0; i < burstCount; i++) {
    const a = (i / Math.max(1, burstCount)) * Math.PI * 2 + time * 2.4;
    const r = 0.35 + Math.random() * 1.1;
    const y = 0.2 + travel * 0.5 + Math.sin(time * 6 + i * 0.27) * 0.1;
    pushParticle(Math.cos(a) * r, y, Math.sin(a) * r, 3.0 + Math.random());
  }
  return true;
};

const TAU = Math.PI * 2;

export function integratePulseCoil(
  p: { phase: number },
  idx: number,
  t: number,
  iN = 0,
  bN = 0,
  travel = 0
): [number, number, number] {
  const phase = p.phase;
  const angle = phase * TAU + t * (0.9 + iN * 2.5) + idx * 0.019;
  const r = 0.35 + (((idx * 0.211 + phase) % 1 + 1) % 1) * (0.9 + iN * 0.8);
  const y = 0.2 + travel * 0.55 + Math.sin(t * 5.0 + phase * 14.0) * 0.08 * (0.3 + bN);
  return [Math.cos(angle) * r, y, Math.sin(angle) * r];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildPulseCoilMesh(
  s?.pulseCoilArmatureM ?? 0,
  s?.pulseCoilCurrentA ?? 0,
  s?.pulseCoilVCap ?? 0
);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integratePulseCoil({ phase }, idx, t, p[0], p[1], p[2]);
