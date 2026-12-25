/**
 * Clip-space depth of the shared camera: 0..1 for WebGPU, −1..1 for WebGL2.
 *
 *   1. The nominal near and far planes land exactly on the backend's range, so
 *      nothing between them is clipped (the GL form on WebGPU lost the first
 *      half of the range: a real near plane of ≈ 0.2, not 0.1).
 *   2. The two conventions differ in depth alone: same x, y and w everywhere,
 *      and d₀₁ = (d_gl + 1) / 2 — the map the shaders' depth constants
 *      (SSAO, contact shadow, SSR) were converted with.
 *   3. A pick ray through a pixel is the same line in both.
 *   4. The overview cull's near plane is the one the projection clips at.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bundleTs } from '../test-harness.mjs';

const { MultiDeviceCamera } = await bundleTs('src/multi-device-camera.ts');
const { rayFromScreen } = await bundleTs('src/assets/gltf/gltf-pick.ts');

const CANVAS = {
  width: 1280, height: 720,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 })
};
const EYE = [4, 6, 12];
const camera = (clipDepth) => new MultiDeviceCamera(
  CANVAS, { position: EYE, target: [0, 1, 0], fov: 45 }, { currentView: 'seg' }, clipDepth
);
const gpu = camera(), gl = camera('webgl');
const NEAR = 0.1, FAR = 200;

const transform = (m, [x, y, z]) => [0, 1, 2, 3].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
/** Depth-buffer value of a point `distance` in front of the camera. */
const depthAt = (cam, distance) => {
  const c = transform(cam.getProjMatrix(), [0.02 * distance, -0.01 * distance, -distance]);
  return c[2] / c[3];
};

describe('clip depth', () => {
  it('near and far planes sit at the ends of the backend\'s range', () => {
    assert.ok(Math.abs(depthAt(gpu, NEAR)) < 1e-5 && Math.abs(depthAt(gpu, FAR) - 1) < 1e-5);
    assert.ok(Math.abs(depthAt(gl, NEAR) + 1) < 1e-5 && Math.abs(depthAt(gl, FAR) - 1) < 1e-5);
    assert.ok(depthAt(gl, 0.15) < 0, 'what WebGPU used to clip away');
  });

  it('only depth differs, by d01 = (d_gl + 1) / 2', () => {
    for (const p of [[0, 1, 0], [3, 0, -8], [-20, 5, -30], [3.9, 5.9, 11.7]]) {
      const a = transform(gpu.getViewProjMatrix(), p), b = transform(gl.getViewProjMatrix(), p);
      for (const i of [0, 1, 3]) assert.equal(a[i], b[i]);
      assert.ok(Math.abs(a[2] / a[3] - (b[2] / b[3] + 1) / 2) < 1e-5, `${a[2] / a[3]} vs ${b[2] / b[3]}`);
    }
  });

  it('a pick ray is the same line either way, and hits what the pixel shows', () => {
    const target = [2, 0.5, -3];
    const c = transform(gpu.getViewProjMatrix(), target);
    const x = (c[0] / c[3] + 1) / 2 * 1280, y = (1 - c[1] / c[3]) / 2 * 720;
    const want = target.map((v, i) => v - EYE[i]);
    const len = Math.hypot(...want);
    for (const cam of [gpu, gl]) {
      const inv = Float32Array.from(cam.invertMatrix(cam.getViewProjMatrix()));
      const { direction } = rayFromScreen(CANVAS, x, y, inv, EYE);
      direction.forEach((v, i) => assert.ok(Math.abs(v - want[i] / len) < 2e-3, `${cam.clipDepth}: ${direction}`));
    }
  });

  it('row 2 of the view-projection is the near plane the cull tests', () => {
    const m = gpu.getViewProjMatrix();
    const plane = [m[2], m[6], m[10], m[14]];
    const scale = Math.hypot(plane[0], plane[1], plane[2]);
    const f = [0, 1, 0].map((v, i) => v - EYE[i]);
    const l = Math.hypot(...f);
    for (const d of [0.05, 0.1, 0.5]) {
      const p = EYE.map((v, i) => v + (f[i] / l) * d);
      const signed = (plane[0] * p[0] + plane[1] * p[1] + plane[2] * p[2] + plane[3]) / scale;
      assert.ok(Math.abs(signed - (d - NEAR)) < 1e-4, `${d} in front of the eye: ${signed} past the near plane`);
    }
  });
});
