/**
 * MHD Hartmann duct — magnet mesh, tracer sprites and timeline parcels (lazy
 * chunk, see devices/device-draw.ts). The plant is mhd-plant.ts, the parcels'
 * travel and profile mhd-parcels.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import { MATERIAL_STEEL_BASE, MATERIAL_STRUCTURAL } from '../material-roles';
import { hartmannShape } from '../../physics/hartmann';
import type { DeviceDrawModule } from '../types';
import { advanceMhdTravel, MHD_DUCT, mhdParcelPosition } from './mhd-parcels';

/** Pole faces of the drawn magnet gap, |y|. The duct (±MHD_DUCT.halfGapU) sits inside with clearance. */
const POLE_FACE_Y = 0.8;
/** Half-height / radius of the shared instance cylinder (setup-geometry.ts `generateCylinder(0.8, 2.5)`). */
const CYL_HALF_H = 1.25;
const CYL_RADIUS = 0.8;
/** Pole pieces along the flow: three overlapping cylinders span the 4.2-unit duct. */
const POLE_X = [-1.4, 0, 1.4];
/** Return yoke behind the duct: its front face is the backdrop the parcels are read against. */
const YOKE_Z = -(MHD_DUCT.halfWidthU + 0.4 + CYL_RADIUS);

/**
 * C-magnet around an open slot: north pole pieces above the duct, south below,
 * a steel return yoke behind. The duct itself is left open — the parcels
 * (mhd-parcels.ts) are the fluid, and anything drawn across the gap would hide
 * the profile they show. Every part is the one shared instance cylinder, so
 * the electrodes on the two side faces of the duct are not drawn.
 * Pole emissive follows B; the yoke follows the Hartmann number.
 */
export function buildMhdMesh(_flowU = 0.5, bFieldT = 0.4, hartmann = 1): { cylinders: () => InstanceArray } {
  const bN = Math.max(0, Math.min(1, bFieldT / 1.0));
  // Ha spans about 3.8–19 over the bench's field range (physics/constants.json mhd).
  const haN = Math.max(0, Math.min(1, hartmann / 20));
  const upright = [0, 0, 0, 1];
  const north = [0.75, 0.2, 0.25];
  const south = [0.22, 0.32, 0.7];
  const steel = [0.3, 0.32, 0.36];
  const poleY = POLE_FACE_Y + CYL_HALF_H;
  return {
    cylinders: () => [
      ...POLE_X.map((x) => packInstance([x, poleY, 0], MATERIAL_STRUCTURAL, upright, north, 0.1 + bN * 0.4)),
      ...POLE_X.map((x) => packInstance([x, -poleY, 0], MATERIAL_STRUCTURAL, upright, south, 0.08 + bN * 0.35)),
      ...POLE_X.map((x) => packInstance([x, 0, YOKE_Z], MATERIAL_STEEL_BASE, upright, steel, 0.02 + haN * 0.04))
    ]
  };
}

const fract = (v: number): number => v - Math.floor(v);

/**
 * Tracer sprites in the duct (WebGPU effects layer). Each rides its own lane
 * at the local Hartmann speed u(η) and is re-released at the inlet on its own
 * phase, so the cloud's leading edge is the velocity profile — the same
 * solution the timelines draw (mhd-parcels.ts), with no swirl: fully
 * developed laminar duct flow has no cross-stream motion.
 */
export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const state = instance.physicsState;
  const hartmann = state?.mhdHartmann ?? 0;
  const travel = state ? advanceMhdTravel(state, time) : 0;
  const channelGate = Math.pow(gate(energy, 0.18, 0.65), 1.4);
  const tracerCount = Math.floor(budget * 0.45 * channelGate);
  for (let i = 0; i < tracerCount; i++) {
    const lane = i + 0.5;
    // Inside 92 % of the gap: a tracer on the wall itself would never leave the inlet.
    const eta = (fract(lane * 0.7548777) * 2 - 1) * 0.92;
    const zeta = fract(lane * 0.5698403) * 2 - 1;
    const tau = fract(travel + fract(lane * 0.381966));
    pushParticle(
      MHD_DUCT.xIn + MHD_DUCT.lengthU * tau * hartmannShape(eta, hartmann),
      eta * MHD_DUCT.halfGapU,
      zeta * MHD_DUCT.halfWidthU,
      // Effect type 0: drawn like the timeline markers, not as an electric filament.
      fract(lane * 0.123)
    );
  }
  return true;
};

export const mesh: DeviceDrawModule['mesh'] = (s) => buildMhdMesh(s?.mhdFlowU ?? 0.5, s?.mhdBFieldT ?? 0.4, s?.mhdHartmann ?? 1);

/** The fourth value, u/u(0), is the speed the WebGL2 shader tints by. */
export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, _phase, _t, p) => mhdParcelPosition(idx, p[0], p[2]);
