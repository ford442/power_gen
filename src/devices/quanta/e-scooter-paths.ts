/**
 * E-scooter scene points and energy-packet paths — the small, eager half of
 * the drawing (the CPU particle path and the GPU uniforms need it at boot).
 * The mesh itself is e-scooter-mesh.ts, loaded on first draw.
 */

import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { SCOOTER_GENERATORS } from './e-scooter-generators';

/**
 * Device-local render units. The plugin primitive is a 1.6 Ø × 2.5 cylinder,
 * so the scooter is drawn ≈ 20 units per metre of wheel (wheelR 5 for a 10″
 * tyre) and the bar sits lower than a real one to keep the frame compact.
 * Packet points are mirrored in posScooter (particle-compute.wgsl).
 */
export const SCOOTER_SCENE = Object.freeze({
  rearHub: [-16, 5, 0] as const,
  frontHub: [16, 5, 0] as const,
  wheelR: 5,
  wheelSegments: 14,
  deckY: 6.2,
  battery: [-4, 3.2, 0] as const,
  batteryCells: 6,
  batteryPitch: 2,
  controller: [7, 2.6, 0] as const,
  handlebar: [13, 28, 0] as const,
  /** Generator hardware, by SCOOTER_GENERATORS index (0 = none). */
  generator: [
    [7, 2.6, 0],
    [12, 33, 0],
    [16.5, 22, 0],
    [-23, 2, 0],
    [2, 9.6, 0],
    [-15, 12, 0]
  ] as const,
  /** Packets run in this plane, in front of the body. */
  pipeZ: 3.2,
  /** Road scroll / wheel spin, render units per metre travelled (slowed so the eye can follow). */
  unitsPerMetre: 3.5
});

const pipePoint = (p: readonly number[]): readonly [number, number, number] => [p[0], p[1], SCOOTER_SCENE.pipeZ];

/**
 * Packet end points (pipeZ plane). The bus runs low, under the battery, so
 * pipes and packets do not hide the cells. Mirrored in posScooter.
 */
export const SCOOTER_PIPES = Object.freeze({
  solar: [0, 7.4, 3.2] as const,
  controller: [7, 1.2, 3.2] as const,
  battery: [-4, 1.2, 3.2] as const,
  motor: [-16, 5, 3.2] as const,
  /** Where each generator (SCOOTER_GENERATORS index) feeds from. Index 0 = none. */
  aux: SCOOTER_SCENE.generator.map(pipePoint)
});

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const clamp01 = (x: number): number => clamp(x, 0, 1);

/**
 * The four packet flows: deck solar (0..1), generator (index + 0..0.99),
 * battery (−1..1, + charging), hub (−1..1, + motoring).
 */
export function scooterParticleUniforms(
  s: Partial<Pick<DevicePhysicsState, 'scooterSolarW' | 'scooterAuxW' | 'scooterGeneratorIndex' | 'scooterBatteryW' | 'scooterMotorW'>>
): [number, number, number, number] {
  const gi = clamp(Math.round(s.scooterGeneratorIndex ?? 0), 0, SCOOTER_GENERATORS.length - 1);
  return [
    clamp01((s.scooterSolarW ?? 0) / 40),
    gi + Math.min(0.99, Math.max(0, (s.scooterAuxW ?? 0) / 400)),
    clamp((s.scooterBatteryW ?? 0) / 600, -1, 1),
    clamp((s.scooterMotorW ?? 0) / 800, -1, 1)
  ];
}

/**
 * Energy packet `idx` on its pipe, or null when that pipe carries nothing.
 * Mirrors posScooter in particle-compute.wgsl.
 */
export function scooterPacketPosition(
  idx: number,
  phase: number,
  t: number,
  flows: readonly number[]
): [number, number, number] | null {
  const P = SCOOTER_PIPES;
  const pipe = idx % 4;
  let f = flows[pipe] ?? 0;
  let a: readonly number[] = P.solar;
  let b: readonly number[] = P.controller;
  if (pipe === 1) {
    const gi = clamp(Math.floor(f), 0, P.aux.length - 1);
    f = f - Math.floor(f);
    a = P.aux[gi];
  } else if (pipe === 2) {
    a = P.controller; b = P.battery;
  } else if (pipe === 3) {
    a = P.controller; b = P.motor;
  }
  if (Math.abs(f) < 0.01) return null;
  let u = (((phase + t * (0.2 + 0.8 * Math.abs(f))) % 1) + 1) % 1;
  const wob = 0.1 * Math.sin(idx * 1.7 + t * 3);
  if (pipe === 3 && f < 0) {
    // Regen: off the tyre into the hub (first 35 %), then hub → controller.
    if (u < 0.35) {
      const k = u / 0.35;
      const ang = idx * 2.39996 - t * 2;
      const r = SCOOTER_SCENE.wheelR * (1 - k);
      return [b[0] + r * Math.cos(ang), b[1] + r * Math.sin(ang), b[2]];
    }
    u = 1 - (u - 0.35) / 0.65;
  } else if (f < 0) {
    u = 1 - u;
  }
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u + wob, a[2] + (b[2] - a[2]) * u];
}
