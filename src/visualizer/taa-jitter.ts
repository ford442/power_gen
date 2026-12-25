/**
 * Sub-pixel camera jitter for temporal AA (docs/LIGHTING_RIG.md → Anti-aliasing).
 *
 * While the TAA pass runs, the scene is drawn with its projection shifted by a
 * different fraction of a pixel each frame, so the history accumulates many
 * sample positions per pixel instead of the same one. Only what rasterises the
 * scene sees the shifted matrix (`host.rasterViewProj`); the camera keeps
 * handing out the plain one, which reprojection, culling, picking, annotations
 * and the shadow fit use.
 *
 * Pure: no GPU, no DOM.
 */

/**
 * Length of the jitter cycle. Long enough to cover a pixel evenly, short
 * enough that the history (about 1 / (1 - weight) frames deep) has seen all of
 * it.
 */
export const TAA_JITTER_FRAMES = 16;

/** Element `index` (1-based) of the van der Corput sequence in `base`. */
export function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base;
    r += f * (i % base);
  }
  return r;
}

/**
 * One cycle of Halton(2, 3) offsets in pixels, x then y. The cycle's mean is
 * subtracted: a short Halton run is not centred, and what is left over would
 * shift the resolved image against the un-jittered one.
 */
export const TAA_JITTER_SEQUENCE: Readonly<Float64Array> = (() => {
  const n = TAA_JITTER_FRAMES;
  const out = new Float64Array(n * 2);
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += (out[i * 2] = halton(i + 1, 2)) / n;
    my += (out[i * 2 + 1] = halton(i + 1, 3)) / n;
  }
  for (let i = 0; i < n; i++) {
    out[i * 2] -= mx;
    out[i * 2 + 1] -= my;
  }
  return out;
})();

/**
 * `viewProj` with everything it projects moved by (`dx`, `dy`) pixels, x right
 * and y down, on a `width` × `height` target. Column-major; `out` may be
 * `viewProj`. Depth and w are untouched, so the shift is the same at every
 * distance.
 */
export function jitterViewProj(
  viewProj: ArrayLike<number>,
  dx: number, dy: number,
  width: number, height: number,
  out: Float32Array<ArrayBuffer>
): Float32Array<ArrayBuffer> {
  const sx = (2 * dx) / Math.max(width, 1);
  const sy = (-2 * dy) / Math.max(height, 1);
  for (let c = 0; c < 16; c += 4) {
    const w = viewProj[c + 3];
    out[c] = viewProj[c] + sx * w;
    out[c + 1] = viewProj[c + 1] + sy * w;
    out[c + 2] = viewProj[c + 2];
    out[c + 3] = w;
  }
  return out;
}

/**
 * History weight for the TAA blend. High enough to average most of a 16-frame
 * jitter cycle (at 0.8 a still edge visibly shimmers with it), low enough that
 * moving particles, which have no velocity, do not trail. Tuned together with
 * BOX_SIGMA / REJECT_* in passes/taa-resolve.wgsl — docs/LIGHTING_RIG.md →
 * Anti-aliasing has the measurements.
 */
export const TAA_HISTORY_WEIGHT = 0.92;
