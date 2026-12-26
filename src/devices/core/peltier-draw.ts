/**
 * Peltier thermoelectric cooler — mesh, heat tint and air parcels (lazy
 * chunk, see devices/device-draw.ts). The plant is ./peltier-plant.ts.
 *
 * No effect sprites: the old ones were electric "filaments" flickering at
 * random points around the stack, which is nothing a thermoelectric module
 * does. The bodies' temperature colours and the air parcels carry the picture.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import { PELTIER } from '../../../generated/physics-constants';
import { MATERIAL_STEEL_BASE, MATERIAL_STRUCTURAL, MATERIAL_QUANTA_COIL } from '../material-roles';
import { irColour } from '../../thermal/ir-view';
import type { DeviceDrawModule } from '../types';
import { CYL_H, peltierMeshTemps, type PeltierMeshTemps } from './peltier-air';

export { PELTIER_AIR, advancePeltierAir, peltierMeshTemps } from './peltier-air';

/**
 * Temperature → colour: blue 60 K below ambient, neutral grey at ambient, red
 * 80 K above: the bench's everyday tint. `?thermal=1` replaces it with the IR
 * view's ramp and scale (thermal/ir-view.ts).
 */
export function peltierTempColor(tempK: number): [number, number, number] {
  const d = tempK - PELTIER.ambientK;
  const neutral = [0.5, 0.52, 0.55];
  const end = d < 0 ? [0.12, 0.35, 0.95] : [0.95, 0.22, 0.1];
  const w = Math.max(0, Math.min(1, d < 0 ? -d / 60 : d / 80));
  return [
    neutral[0] + (end[0] - neutral[0]) * w,
    neutral[1] + (end[1] - neutral[1]) * w,
    neutral[2] + (end[2] - neutral[2]) * w
  ];
}

/**
 * Three stacked bodies, each one instance cylinder, each coloured by its own
 * temperature from the plant: heat sink (bottom), module (middle), cold block
 * (top). With the current reversed the block turns red and the sink side
 * cools — the colours follow the plant, not a fixed hot-below-cold picture.
 */
export function buildPeltierMesh(temps: PeltierMeshTemps = peltierMeshTemps(), o: { ir?: boolean } = {}): { cylinders: () => InstanceArray } {
  const upright = [0, 0, 0, 1];
  // In the IR view (`?thermal=1`) each body carries its colour on the view's own ramp and scale, unlit.
  const colour = (k: number): number[] => (o.ir ? irColour(k) : peltierTempColor(k));
  const glow = (k: number): number => (o.ir ? 0 : 0.04 + 0.3 * Math.min(1, Math.abs(k - PELTIER.ambientK) / PELTIER.deltaTRefK));
  return {
    cylinders: () => [
      packInstance([0, -CYL_H, 0], MATERIAL_STEEL_BASE, upright, colour(temps.sinkK), glow(temps.sinkK)),
      packInstance([0, 0, 0], MATERIAL_QUANTA_COIL, upright, colour(temps.moduleK), glow(temps.moduleK)),
      packInstance([0, CYL_H, 0], MATERIAL_STRUCTURAL, upright, colour(temps.blockK), glow(temps.blockK))
    ]
  };
}

/**
 * Mode 4 — Peltier air parcels beside the heat sink (even idx) and the cold
 * block (odd idx). Mirrors posPeltier in particle-compute.wgsl.
 * @param sinkTravel / blockTravel fractional drift (devices/core/peltier-air.ts advancePeltierAir)
 */
export function integratePeltier(
  p: { phase: number },
  idx: number,
  _t: number,
  sinkTravel = 0,
  blockTravel = 0
): [number, number, number] {
  const phase = p.phase;
  const onBlock = idx % 2 === 1;
  const travel = onBlock ? blockTravel : sinkTravel;
  const yBody = onBlock ? 2.5 : -2.5;
  const a = ((((idx * 0.618034) % 1) + 1) % 1) * 6.28318;
  const r = 0.95 + ((((idx * 0.211 + phase) % 1) + 1) % 1) * 0.5;
  const u = (((phase + travel) % 1) + 1) % 1;
  return [Math.cos(a) * r, yBody + (u - 0.5) * 2.6, Math.sin(a) * r];
}

export const mesh: DeviceDrawModule['mesh'] = (s, { ir }) => buildPeltierMesh(peltierMeshTemps(s), { ir });

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integratePeltier({ phase }, idx, t, p[0], p[1]);
