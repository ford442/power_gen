// ============================================================================
// SEG stator rings — one mesh, both renderers
// ============================================================================
// Every ring of the layout preset, concentric on the rollers' own plane, in
// scene units. WebGPU draws it with the unscaled `segEnhanced` pipeline and
// WebGL2 with an identity model matrix: one instance, no radii of their own.

import type { SegLayout } from './devices/types';
import type { UVMesh } from './renderers/shared/primitive-geometry';
import { generateDiscWithUVs } from './visualizer/primitives';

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

export function buildStatorRingsMesh(layout: SegLayout): UVMesh & { indices: Uint16Array } {
  const parts = statorRingExtents(layout).map((e) => ({
    y: (e.yMin + e.yMax) * 0.5,
    mesh: generateDiscWithUVs(e.inner, e.outer, e.yMax - e.yMin, RING_SEGMENTS)
  }));
  const vertices = new Float32Array(parts.reduce((n, p) => n + p.mesh.vertices.length, 0));
  const indices = new Uint16Array(parts.reduce((n, p) => n + p.mesh.indices.length, 0));
  let v = 0;
  let i = 0;
  for (const { y, mesh } of parts) {
    vertices.set(mesh.vertices, v);
    for (let k = v + 1; k < v + mesh.vertices.length; k += 8) vertices[k] += y;
    for (let k = 0; k < mesh.indices.length; k++) indices[i + k] = mesh.indices[k] + v / 8;
    v += mesh.vertices.length;
    i += mesh.indices.length;
  }
  return { vertices, indices };
}
