/**
 * Halbach field visualizer — drawing (lazy chunk, see devices/device-draw.ts).
 * The array model and its field lines are halbach-viz.ts and physics/halbach-field.
 */

import { packInstance, type InstanceArray, type InstanceFloats } from '../../device-mesh-layouts';
import { buildHalbachSegments } from './halbach-field';
import type { HalbachConfig } from './halbach-field';
import type { DeviceDrawModule } from '../types';
import { SCENE_SCALE, RADIUS_M, THICKNESS_M, halbachConfigFromState } from './halbach-viz';

function yawQuat(angleRad: number): number[] {
  const half = angleRad * 0.5;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

function magnetColor(i: number, n: number, magAngleDeg: number): number[] {
  const hue = (i / n + magAngleDeg / 360) % 1;
  const north = hue < 0.5;
  return north
    ? [0.12 + hue * 0.4, 0.45 + hue * 0.3, 0.92]
    : [0.82, 0.22 + hue * 0.2, 0.18];
}

/** Build magnet segment cylinders for ring or linear Halbach layout. */
function buildSegmentInstances(config: HalbachConfig): InstanceArray {
  const segments = buildHalbachSegments(config);
  const out: InstanceArray = [];
  const majorR = RADIUS_M * SCENE_SCALE;
  const thick = THICKNESS_M * SCENE_SCALE * 3.5;

  if (config.layout === 'linear') {
    for (const seg of segments) {
      const x = seg.position.x * SCENE_SCALE;
      const mAngle = Math.atan2(seg.moment.z, seg.moment.x);
      const rot = yawQuat(mAngle);
      const color = magnetColor(seg.index, segments.length, config.magAngleDeg);
      out.push(packInstance([x, 0.2, 0], thick, rot, color, 0.32));
    }
    return out;
  }

  for (const seg of segments) {
    const x = seg.position.x * SCENE_SCALE;
    const z = seg.position.z * SCENE_SCALE;
    const mAngle = Math.atan2(seg.moment.z, seg.moment.x);
    const rot = yawQuat(mAngle);
    const color = magnetColor(seg.index, segments.length, config.magAngleDeg);
    out.push(packInstance([x, 0.2, z], thick, rot, color, 0.3));
  }
  return out;
}

function buildBaseInstances(): InstanceArray {
  const steel = [0.4, 0.42, 0.46];
  return [
    packInstance([0, -0.5, 0], 1, [0, 0, 0, 1], steel, 0.04),
    packInstance([0, 0.05, 0], 1, [0, 0, 0, 1], [0.3, 0.32, 0.36], 0.02)
  ];
}

/** Slice plane marker (thin disc) for |B| heatmap reference. */
function buildSlicePlaneInstance(): InstanceFloats {
  return packInstance([0, 0.02, 0], 20, [0, 0, 0, 1], [0.2, 0.55, 0.9], 0.08);
}

export function buildHalbachVizMesh(config: HalbachConfig): { cylinders: () => InstanceArray } {
  return {
    cylinders: (): InstanceArray => [
      ...buildBaseInstances(),
      ...buildSegmentInstances(config),
      buildSlicePlaneInstance()
    ]
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const fieldGate = Math.pow(gate(energy, 0.15, 0.85), 1.2);
  const sparkCount = Math.floor(budget * 0.45 * fieldGate);
  for (let i = 0; i < sparkCount; i++) {
    const a = (i / Math.max(1, sparkCount)) * Math.PI * 2 + time * 0.8;
    const r = 0.8 + Math.random() * 2.2;
    const y = 0.2 + Math.sin(time * 3 + i * 0.2) * 0.1;
    pushParticle(Math.cos(a) * r, y, Math.sin(a) * r, 3.0 + Math.random());
  }
  return true;
};

const TAU = Math.PI * 2;

export function integrateHalbach(
  p: { phase: number },
  idx: number,
  t: number,
  segN = 8,
  peakB = 0.5
): [number, number, number] {
  const phase = p.phase;
  const angle = phase * TAU + t * (0.5 + peakB * 0.8) + idx * 0.013;
  const r = 0.7 + (((idx * 0.173 + segN * 0.04) % 1 + 1) % 1) * 2.4;
  const y = 0.25 + Math.sin(t * 2.8 + phase * 9.0) * 0.12 * (0.35 + peakB);
  return [Math.cos(angle) * r, y, Math.sin(angle) * r];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildHalbachVizMesh(halbachConfigFromState(s));

/** The shader gets N / 24; the path wants N back. */
export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateHalbach({ phase }, idx, t, Math.round(p[0] * 24), p[1]);
