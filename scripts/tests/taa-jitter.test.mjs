/**
 * taa-jitter — src/visualizer/taa-jitter.ts: the sub-pixel camera offsets
 * temporal AA accumulates over (docs/LIGHTING_RIG.md → Temporal AA).
 *
 *  1. Halton values against the textbook radical inverse.
 *  2. The cycle: every offset within a pixel, centred on the pixel (a biased
 *     one shifts the resolved image), and spread over it — each quarter of the
 *     pixel gets a quarter of the samples.
 *  3. The matrix: every projected point moves by exactly the asked number of
 *     pixels whatever its distance; depth and w do not change.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { bundleTs } from '../test-harness.mjs';

let halton, jitterViewProj, SEQ, N, MultiDeviceCamera;
before(async () => {
  ({ halton, jitterViewProj, TAA_JITTER_SEQUENCE: SEQ, TAA_JITTER_FRAMES: N, MultiDeviceCamera } = await bundleTs({
    contents: "export * from './src/visualizer/taa-jitter.ts'; export { MultiDeviceCamera } from './src/multi-device-camera.ts';",
    sourcefile: 'taa-jitter-entry.ts'
  }));
});

const close = (a, b, eps, label) => assert.ok(Math.abs(a - b) <= eps, `${label}: ${a} vs ${b}`);

describe('Halton sequence', () => {
  it('base 2 and base 3 radical inverses', () => {
    [1 / 2, 1 / 4, 3 / 4, 1 / 8, 5 / 8].forEach((v, i) => close(halton(i + 1, 2), v, 1e-12, `H2(${i + 1})`));
    [1 / 3, 2 / 3, 1 / 9, 4 / 9, 7 / 9].forEach((v, i) => close(halton(i + 1, 3), v, 1e-12, `H3(${i + 1})`));
  });
});

describe('jitter cycle', () => {
  const offsets = () => Array.from({ length: N }, (_, i) => [SEQ[i * 2], SEQ[i * 2 + 1]]);

  it('stays within the pixel and is centred on it', () => {
    for (const [x, y] of offsets()) assert.ok(Math.abs(x) <= 0.55 && Math.abs(y) <= 0.55, `(${x}, ${y})`);
    for (const axis of [0, 1]) close(offsets().reduce((s, o) => s + o[axis], 0) / N, 0, 1e-12, `mean of axis ${axis}`);
  });

  it('covers the pixel evenly', () => {
    const quarters = new Map();
    for (const [x, y] of offsets()) {
      const q = `${x < 0 ? 'l' : 'r'}${y < 0 ? 't' : 'b'}`;
      quarters.set(q, (quarters.get(q) ?? 0) + 1);
    }
    assert.equal(quarters.size, 4);
    for (const [q, count] of quarters) assert.ok(Math.abs(count - N / 4) <= 1, `${q}: ${count} of ${N}`);
  });
});

describe('jittered view-projection', () => {
  const W = 960, H = 540;
  /** Pixel position, NDC depth and w of a world point. */
  const project = (m, [x, y, z]) => {
    const c = [0, 1, 2, 3].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
    return { x: (c[0] / c[3] * 0.5 + 0.5) * W, y: (0.5 - c[1] / c[3] * 0.5) * H, depth: c[2] / c[3], w: c[3] };
  };

  it('moves every point by the same pixels, right and down, at any distance', () => {
    const camera = new MultiDeviceCamera(
      { width: W, height: H }, { position: [4, 6, 12], target: [0, 1, 0], fov: 45 }, { currentView: 'seg' }
    );
    const vp = Float64Array.from(camera.getViewProjMatrix());
    const out = jitterViewProj(vp, 0.3, -0.45, W, H, new Float32Array(16));
    for (const p of [[0, 0, 0], [3, 2, 8], [-9, 1, -40], [1, 5, 11]]) {
      const a = project(vp, p), b = project(out, p);
      close(b.x - a.x, 0.3, 2e-3, `x of ${p}`);
      close(b.y - a.y, -0.45, 2e-3, `y of ${p}`);
      close(b.depth, a.depth, 1e-6, `depth of ${p}`);
      close(b.w, a.w, 1e-5, `w of ${p}`);
    }
  });

  it('writes in place', () => {
    const m = Float32Array.from({ length: 16 }, (_, i) => i + 1);
    const apart = jitterViewProj(m, 0.25, 0.5, W, H, new Float32Array(16));
    assert.deepEqual([...jitterViewProj(m, 0.25, 0.5, W, H, m)], [...apart]);
  });
});
