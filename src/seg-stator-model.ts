// ============================================================================
// SEG stator rings — one mesh, both renderers
// ============================================================================
// Every ring of the layout preset, concentric on the rollers' own plane, in
// scene units. WebGPU draws it with the unscaled `segEnhanced` pipeline and
// WebGL2 with an identity model matrix: one instance, no radii of their own.
// Each vertex says which layer it belongs to, so the shaders hold no layout.

import type { SegLayout } from './devices/types';
import type { UVMesh } from './renderers/shared/primitive-geometry';
import { ROSCHIN_RING, SEG_LAYER_COPPER, SEG_LAYER_MAGNET, SEG_LAYERS } from '../generated/seg-layers';

const RING_SEGMENTS = 96;

/** Radial and vertical extent of one stator ring, scene units. */
export interface StatorRingExtent {
  inner: number;
  outer: number;
  yMin: number;
  yMax: number;
}

export function statorRingExtents(layout: SegLayout): StatorRingExtent[] {
  const ws = layout.worldScale;
  return layout.rings.map((ring) => {
    const y = ring.statorY * ws;
    const half = ring.statorHeightM * ws * 0.5;
    return { inner: ring.statorInnerM * ws, outer: ring.statorOuterM * ws, yMin: y - half, yMax: y + half };
  });
}

/** One concentric band of a ring: where it lies and which layer (index into SEG_LAYERS) it is. */
export interface StatorBand {
  layer: number;
  inner: number;
  outer: number;
}

/**
 * The bands of one ring, inside → outside, in the unit of `inner` / `outer`.
 *
 * Laminated presets: SEG_LAYERS over the ring's radial width. Roschin–Godin:
 * one magnet body, and the copper foil around it at its true thickness — a line
 * too thin to see from the default camera on the top face, but the whole outer
 * wall. (`metre` is the unit's size, for that thickness.)
 */
export function statorBands(laminated: boolean, inner: number, outer: number, metre = 1): StatorBand[] {
  if (!laminated) {
    const foil = outer - ROSCHIN_RING.foilThicknessM * metre;
    return [
      { layer: SEG_LAYER_MAGNET, inner, outer: foil },
      { layer: SEG_LAYER_COPPER, inner: foil, outer }
    ];
  }
  const width = outer - inner;
  return SEG_LAYERS.map((l, layer) => ({
    layer,
    inner: inner + l.rInner * width,
    outer: inner + l.rOuter * width
  }));
}

/**
 * Every ring, band by band: top and bottom faces per band, plus the ring's inner
 * and outer walls (the faces between two bands are inside the ring, so there are
 * none). Interleaved position, normal, uv with
 *   u — pole pairs counted around the ring: fract(u) < 0.5 is drawn as north;
 *   v — the layer id, constant over a band.
 * One pole pair per roller of the full ring is a drawing choice: the sources
 * describe magnetised rings but give no pattern that could be reproduced.
 */
export function buildStatorRingsMesh(layout: SegLayout): UVMesh & { indices: Uint16Array } {
  const extents = statorRingExtents(layout);
  const vertices: number[] = [];
  const indices: number[] = [];

  /** Quad strip around the ring between two (radius, y) edges, `a` then `b`, wound for normal (nr, ny). */
  const strip = (
    a: readonly [number, number], b: readonly [number, number],
    nr: number, ny: number, poles: number, layer: number
  ): void => {
    const base = vertices.length / 8;
    for (let i = 0; i <= RING_SEGMENTS; i++) {
      const turn = i / RING_SEGMENTS;
      const c = Math.cos(turn * Math.PI * 2);
      const s = Math.sin(turn * Math.PI * 2);
      for (const [r, y] of [a, b]) vertices.push(c * r, y, s * r, c * nr, ny, s * nr, turn * poles, layer);
    }
    for (let i = base; i < base + RING_SEGMENTS * 2; i += 2) indices.push(i, i + 2, i + 1, i + 1, i + 2, i + 3);
  };

  layout.rings.forEach((ring, i) => {
    const { inner, outer, yMin, yMax } = extents[i];
    const bands = statorBands(layout.laminated, inner, outer, layout.worldScale);
    const poles = ring.fullCount;
    for (const { layer, inner: r0, outer: r1 } of bands) {
      strip([r0, yMax], [r1, yMax], 0, 1, poles, layer);
      strip([r1, yMin], [r0, yMin], 0, -1, poles, layer);
    }
    strip([outer, yMax], [outer, yMin], 1, 0, poles, bands[bands.length - 1].layer);
    strip([inner, yMin], [inner, yMax], -1, 0, poles, bands[0].layer);
  });
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}
