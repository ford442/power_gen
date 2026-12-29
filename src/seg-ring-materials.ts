// ============================================================================
// SEG ring materials — volumes, masses and speeds computed from the layout
// ============================================================================
// Pure: geometry × the layer table (generated/seg-layers.ts). What is documented,
// assumed, computed or only claimed is decided here, so the panel that shows
// these numbers (seg-ring-panel.ts) cannot label them by itself.

import { ROSCHIN_RING, SEG_LAYERS, SEG_LAYER_MAGNET } from '../generated/seg-layers';
import type { SegLayout, SegLayoutRing } from './devices/types';
import { SEG_PHASE_RATE } from './seg-kinematics';
import { statorBands, statorRingExtents } from './seg-stator-model';

/**
 * Where a shown value comes from.
 *  spec     — a source describes it
 *  assumed  — our choice, no source gives it
 *  sim      — computed by this model
 *  claim    — asserted in the literature, never independently verified
 */
export type Provenance = 'spec' | 'assumed' | 'sim' | 'claim';

export type RingPart = 'stator' | 'rollers';

export interface LayerAmount {
  /** Index into SEG_LAYERS. */
  layer: number;
  name: string;
  material: string;
  /** Band edges, metres from the axis of the ring (stator) or of the roller. */
  innerM: number;
  outerM: number;
  volumeM3: number;
  massKg: number;
  remanenceT: number | null;
}

export interface RingMaterials {
  part: RingPart;
  layers: LayerAmount[];
  volumeM3: number;
  massKg: number;
}

/** Volume of an annular cylinder. */
const annulus = (r0: number, r1: number, h: number): number => Math.PI * (r1 * r1 - r0 * r0) * h;

/** Layer by layer, one stator ring or all the rollers of that ring (the full count, not the drawn one). */
export function ringMaterials(layout: SegLayout, ring: SegLayoutRing, part: RingPart): RingMaterials {
  const [inner, outer, height, pieces] = part === 'stator'
    ? [ring.statorInnerM, ring.statorOuterM, ring.statorHeightM, 1]
    : [0, ring.rollerRadiusM, ring.rollerHeightM, ring.fullCount];
  const layers = statorBands(layout.laminated, inner, outer).map((band): LayerAmount => {
    const l = SEG_LAYERS[band.layer];
    const volumeM3 = annulus(band.inner, band.outer, height) * pieces;
    const magnetBody = !layout.laminated && band.layer === SEG_LAYER_MAGNET;
    return {
      layer: band.layer,
      name: layout.laminated ? l.name : magnetBody ? 'Magnet body' : 'Copper foil',
      material: magnetBody ? 'rare-earth magnet (NdFeB density assumed)' : l.material,
      innerM: band.inner,
      outerM: band.outer,
      volumeM3,
      massKg: volumeM3 * l.densityKgM3,
      remanenceT: magnetBody ? ROSCHIN_RING.remanenceT : l.remanenceT
    };
  });
  return {
    part,
    layers,
    volumeM3: layers.reduce((s, l) => s + l.volumeM3, 0),
    massKg: layers.reduce((s, l) => s + l.massKg, 0)
  };
}

export interface RingSpeed {
  rpm: number;
  metresPerSecond: number;
  /** How many times slower than that the picture turns. */
  drawnSlowdown: number;
}

/**
 * Orbit speed of a ring's rollers, on the operator panel's own scale: `innerRpm`
 * is its inner-ring reading, and the other rings keep the layout's speed ratio.
 * The rollers are drawn far slower than the gauge says — at 3000 rpm nothing
 * could be seen — and the ratio is part of the answer.
 */
export function ringSpeed(layout: SegLayout, ring: SegLayoutRing, innerRpm: number, segOmega: number): RingSpeed {
  const ref = layout.rings[0];
  const rpm = innerRpm * (ring.speed / ref.speed);
  const drawnRpm = SEG_PHASE_RATE * segOmega * ring.speed * (30 / Math.PI);
  return {
    rpm,
    metresPerSecond: (rpm * Math.PI / 30) * ring.orbitRadiusM,
    drawnSlowdown: drawnRpm > 0 ? rpm / drawnRpm : 1
  };
}

export const RING_NAMES: Record<number, string[]> = {
  1: ['Single ring'],
  3: ['Inner ring', 'Middle ring', 'Outer ring']
};

export function ringName(layout: SegLayout, index: number): string {
  return RING_NAMES[layout.rings.length]?.[index] ?? `Ring ${index + 1}`;
}

export interface RingHit {
  ringIndex: number;
  part: RingPart;
  /** Index into SEG_LAYERS of the band under the ray. */
  layer: number;
  distance: number;
}

/** Nearest hit of a ray with an upright annular cylinder about the origin, as [distance, radius]. */
function hitAnnulus(o: readonly number[], d: readonly number[], r0: number, r1: number, y0: number, y1: number): [number, number] | null {
  let best: [number, number] | null = null;
  const keep = (t: number, r: number): void => {
    if (t > 1e-6 && (!best || t < best[0])) best = [t, r];
  };
  if (Math.abs(d[1]) > 1e-9) {
    for (const y of [y0, y1]) {
      const t = (y - o[1]) / d[1];
      const r = Math.hypot(o[0] + d[0] * t, o[2] + d[2] * t);
      if (r >= r0 && r <= r1) keep(t, r);
    }
  }
  const a = d[0] * d[0] + d[2] * d[2];
  const b = o[0] * d[0] + o[2] * d[2];
  for (const r of [r0, r1]) {
    const disc = b * b - a * (o[0] * o[0] + o[2] * o[2] - r * r);
    if (a < 1e-12 || disc < 0) continue;
    for (const sign of [-1, 1]) {
      const t = (-b + sign * Math.sqrt(disc)) / a;
      const y = o[1] + d[1] * t;
      if (y >= y0 && y <= y1) keep(t, r);
    }
  }
  return best;
}

/**
 * The stator ring or roller a ray points at. `origin` is in the bench's own scene
 * units; `rollersXZ` are the drawn roller centres (computeRollerPositionsXZ).
 */
export function pickSegRing(
  layout: SegLayout, rollersXZ: ArrayLike<number>, origin: readonly number[], direction: readonly number[]
): RingHit | null {
  const ws = layout.worldScale;
  let best: RingHit | null = null;
  const offer = (ringIndex: number, part: RingPart, hit: [number, number] | null, inner: number, outer: number): void => {
    if (!hit || (best && hit[0] >= best.distance)) return;
    const bands = statorBands(layout.laminated, inner, outer, ws);
    const band = bands.find((b) => hit[1] < b.outer) ?? bands[bands.length - 1];
    best = { ringIndex, part, layer: band.layer, distance: hit[0] };
  };
  const extents = statorRingExtents(layout);
  let flat = 0;
  layout.rings.forEach((ring, i) => {
    const e = extents[i];
    offer(i, 'stator', hitAnnulus(origin, direction, e.inner, e.outer, e.yMin, e.yMax), e.inner, e.outer);
    const r = ring.rollerRadiusM * ws;
    const half = ring.rollerHeightM * ws * 0.5;
    for (let k = 0; k < ring.count; k++, flat++) {
      const local = [origin[0] - rollersXZ[flat * 2], origin[1], origin[2] - rollersXZ[flat * 2 + 1]];
      offer(i, 'rollers', hitAnnulus(local, direction, 0, r, -half, half), 0, r);
    }
  });
  return best;
}
