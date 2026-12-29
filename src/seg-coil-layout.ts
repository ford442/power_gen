// ============================================================================
// SEG coil ring — where the pickup coils and electromagnets stand, and what a
// pickup coil reads. Derived from the roller layout, never a fixed radius:
// the old 7.0 / 7.2 belonged to the 8/12/16 layout whose outer orbit was 5.5.
// ============================================================================
//
// Radially, outside the outer roller ring and inside the safety cage:
//
//   envelope = outer orbit + outer roller radius
//   pickup   = envelope + clearance + half the pickup coil's depth
//   magnet   = pickup's outer face + clearance + half the electromagnet's depth
//
// The coil depths and the clearance are shares of the room between the roller
// envelope and the cage (seg-frame-model.ts), so every preset fits.
// ============================================================================

import type { SegLayout } from './devices/types';
import { ringSpeedNorm } from './seg-kinematics';

/** Cage bar radius ÷ roller envelope radius (seg-frame-model.ts draws the cage there). */
export const SEG_CAGE_RADIUS_RATIO = 1.15;

/** Pickup coils round the ring (coil instance buffers hold 24). */
export const SEG_PICKUP_COIL_COUNT = 24;

export interface SegCoilMesh {
  /** Radius of the ring the coils stand on, scene units. */
  radius: number;
  /** Coil cylinder radius (half its radial depth) and height, scene units. */
  meshRadius: number;
  meshHeight: number;
}

export interface SegCoilLayout {
  /** Outer orbit + outer roller radius, scene units. */
  envelopeRadius: number;
  /** Outer ring's orbit radius, scene units. */
  outerOrbitRadius: number;
  clearance: number;
  pickup: SegCoilMesh;
  electromagnet: SegCoilMesh;
  /** Mid-gap between the outer rollers and the pickup coils: where the energy arcs run. */
  arcRadius: number;
  /** Centre distance at which a roller stops inducing anything in a pickup coil. */
  pickupFalloff: number;
}

export function computeSegCoilLayout(layout: SegLayout): SegCoilLayout {
  const ws = layout.worldScale;
  const outer = layout.rings[layout.rings.length - 1];
  const envelopeM = Math.max(...layout.rings.map((r) => r.orbitRadiusM + r.rollerRadiusM));
  const envelopeRadius = envelopeM * ws;
  const outerOrbitRadius = outer.orbitRadiusM * ws;
  const rollerHeight = outer.rollerHeightM * ws;
  const room = envelopeRadius * (SEG_CAGE_RADIUS_RATIO - 1);

  const clearance = room * 0.08;
  const pickupMeshRadius = room * 0.14;
  const magnetMeshRadius = room * 0.22;
  const pickupRadius = envelopeRadius + clearance + pickupMeshRadius;
  const magnetRadius = pickupRadius + pickupMeshRadius + clearance + magnetMeshRadius;

  return {
    envelopeRadius,
    outerOrbitRadius,
    clearance,
    // As tall as the rollers allow, but never a needle: at most 5 radii.
    pickup: { radius: pickupRadius, meshRadius: pickupMeshRadius, meshHeight: Math.min(rollerHeight * 0.6, pickupMeshRadius * 5) },
    electromagnet: { radius: magnetRadius, meshRadius: magnetMeshRadius, meshHeight: Math.min(rollerHeight * 0.9, magnetMeshRadius * 5) },
    arcRadius: envelopeRadius + clearance * 0.5,
    // Twice the closest approach of a roller centre: a roller passing a coil reads 0.5.
    pickupFalloff: 2 * (pickupRadius - outerOrbitRadius)
  };
}

/**
 * Raw (unsmoothed) energy of each pickup coil, 0 … 0.5: how close the nearest
 * roller is, times that roller's tangential speed (1 = inner ring at
 * segOmega 1). Every roller of the layout is a candidate — with the coils
 * outside the device the nearest is an outer-ring roller, which the old
 * `r < 36` loop never reached in a 70-roller layout.
 *
 * @param rollerXZ roller centres [x0, z0, …] in layout order (computeRollerPositionsXZ)
 * @param out      one value per pickup coil
 */
export function computePickupCoilEnergies(
  layout: SegLayout,
  coils: SegCoilLayout,
  rollerXZ: ArrayLike<number>,
  segOmega: number,
  out: Float32Array = new Float32Array(SEG_PICKUP_COIL_COUNT)
): Float32Array {
  const total = Math.min(layout.totalRollers, Math.floor(rollerXZ.length / 2));
  for (let i = 0; i < out.length; i++) {
    const coilAngle = (i / out.length) * Math.PI * 2;
    const coilX = Math.cos(coilAngle) * coils.pickup.radius;
    const coilZ = Math.sin(coilAngle) * coils.pickup.radius;

    let minDist2 = Infinity;
    let nearest = -1;
    for (let r = 0; r < total; r++) {
      const dx = coilX - rollerXZ[r * 2];
      const dz = coilZ - rollerXZ[r * 2 + 1];
      const d2 = dx * dx + dz * dz;
      if (d2 < minDist2) { minDist2 = d2; nearest = r; }
    }
    if (nearest < 0) { out[i] = 0; continue; }

    let ring = layout.rings[0];
    let first = 0;
    for (const candidate of layout.rings) {
      if (nearest < first + candidate.count) { ring = candidate; break; }
      first += candidate.count;
    }
    const proximity = Math.max(0, 1 - Math.sqrt(minDist2) / coils.pickupFalloff);
    out[i] = proximity * ringSpeedNorm(ring, layout, segOmega) * 0.5;
  }
  return out;
}
