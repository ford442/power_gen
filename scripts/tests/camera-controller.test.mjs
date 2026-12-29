/**
 * camera-controller — orbit, zoom and focus transitions about `camera.target`.
 *
 * Usage: npm run test:camera
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { bundleTs, near } from '../test-harness.mjs';

/** The registry pulls in every plugin; a focus only needs these fields. */
const registryStub = {
  name: 'device-registry-stub',
  // camera-gestures.test.mjs stubs the same entry with other devices.
  cacheKey: 'camera-controller',
  setup(build) {
    build.onResolve({ filter: /\/device-registry$/ }, () => ({ path: 'registry', namespace: 'stub' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `export const getMergedDeviceConfig = () => ({
        seg: { position: [0, 0, -8], cameraOffset: [0, 4.8, 12] }
      });`,
      loader: 'js'
    }));
  }
};
const { CameraController, MIN_DISTANCE, MAX_DISTANCE, ORBIT_RAD_PER_PX } =
  await bundleTs('src/camera-controller.ts');
const { MultiDeviceCamera } = await bundleTs('src/multi-device-camera.ts', { plugins: [registryStub] });

const TARGET = [3, 1, -8];
const distance = (cam) => Math.hypot(...cam.position.map((v, i) => v - cam.target[i]));
const polar = (cam) => Math.acos((cam.position[1] - cam.target[1]) / distance(cam));

const nearAll = (actual, expected) =>
  expected.forEach((v, i) => assert.ok(near(actual[i], v, 1e-9), `[${i}] ${actual[i]} != ${v}`));

let controller;
let cam;
beforeEach(() => {
  controller = new CameraController();
  cam = controller.camera;
  cam.target = [...TARGET];
  cam.position = [3, 5.8, 4];
});

describe('orbit', () => {
  it('keeps the distance and the target through 1,000 mixed events', () => {
    const r = distance(cam);
    for (let i = 0; i < 1000; i++) {
      // Drags both ways, pure horizontal, pure vertical, and large flicks.
      const dx = [2, -7, 0, 140][i % 4];
      const dy = [0, 3, -5, -90][(i >> 2) % 4];
      controller.orbit(dx * ORBIT_RAD_PER_PX, dy * ORBIT_RAD_PER_PX);
      assert.ok(near(distance(cam), r, 1e-9), `event ${i}: distance ${distance(cam)}, was ${r}`);
    }
    assert.deepEqual(cam.target, TARGET);
  });

  it('turns about an off-origin target, not the world origin', () => {
    const height = cam.position[1];
    controller.orbit(Math.PI, 0);
    assert.ok(near(cam.position[0], 3, 1e-9));
    assert.ok(near(cam.position[1], height, 1e-9));
    assert.ok(near(cam.position[2], -20, 1e-9), 'eye mirrors through the target in z');
  });

  it('clamps theta short of both poles', () => {
    controller.orbit(0, -100);
    assert.ok(near(polar(cam), 0.1, 1e-9));
    controller.orbit(0, 100);
    assert.ok(near(polar(cam), Math.PI - 0.1, 1e-9));
  });

  it('does nothing with the eye on the target', () => {
    cam.position = [...TARGET];
    controller.orbit(1, 1);
    assert.deepEqual(cam.position, TARGET);
  });
});

describe('zoom', () => {
  it('moves a tenth of the distance per unit, toward the target for +', () => {
    const r = distance(cam);
    controller.zoom(1);
    assert.ok(near(distance(cam), 0.9 * r, 1e-9));
    assert.deepEqual(cam.target, TARGET);
  });

  it('a huge delta stops at MIN_DISTANCE instead of passing through the target', () => {
    const side = Math.sign(cam.position[2] - TARGET[2]);
    controller.zoom(1e6);
    assert.ok(near(distance(cam), MIN_DISTANCE, 1e-9));
    assert.equal(Math.sign(cam.position[2] - TARGET[2]), side);
  });

  it('stops at MAX_DISTANCE', () => {
    for (let i = 0; i < 200; i++) controller.zoom(-5);
    assert.ok(near(distance(cam), MAX_DISTANCE, 1e-9));
  });

  it('ignores zero and junk deltas', () => {
    const before = [...cam.position];
    for (const d of [0, NaN]) controller.zoom(d);
    assert.deepEqual(cam.position, before);
  });
});

describe('focus transition', () => {
  let now = 0;
  let host;
  let rig;
  beforeEach((t) => {
    now = 1000;
    t.mock.method(performance, 'now', () => now);
    globalThis.document = { getElementById: () => null };
    host = { currentView: 'seg' };
    rig = new MultiDeviceCamera({ clientWidth: 1600, clientHeight: 1000 }, cam, host);
    cam.position = [0, 15, 22];
    cam.target = [0, 0, 0];
    rig.focusOnDevice('seg');
  });
  const advance = (seconds) => { now += seconds * 1000; rig.updateCamera(seconds); };

  it('untouched, it ends on the bench framing', () => {
    advance(2);
    nearAll(cam.position, [0, 4.8, 4]);
    nearAll(cam.target, [0, 0, -8]);
    assert.equal(cam.transitionActive, false);
  });

  it('a drag part-way sticks, and the bench still ends centred at that distance', () => {
    advance(0.5);
    controller.orbit(0.6, 0.1);
    const offset = cam.position.map((v, i) => v - cam.target[i]);
    for (let i = 0; i < 20; i++) advance(0.1);
    cam.target.forEach((v, i) => assert.ok(near(v, [0, 0, -8][i], 1e-9), `target[${i}] = ${v}`));
    cam.position.forEach((v, i) => assert.ok(near(v - cam.target[i], offset[i], 1e-9), `offset[${i}]`));
  });

  it('a zoom part-way sticks too', () => {
    advance(0.5);
    controller.zoom(1);
    const r = distance(cam);
    advance(2);
    assert.ok(near(distance(cam), r, 1e-9));
  });

  it('a press without movement leaves the transition alone', () => {
    advance(0.5);
    controller.orbit(0, 0);
    controller.zoom(0);
    advance(2);
    nearAll(cam.position, [0, 4.8, 4]);
  });

  it('a later transition (next tour step) takes the eye back', () => {
    controller.orbit(0.5, 0);
    rig.startCameraTransition([1, 2, 3], [0, 0, 0]);
    advance(2);
    nearAll(cam.position, [1, 2, 3]);
  });

  it('resetView re-frames the current view after any amount of input', () => {
    advance(2);
    controller.orbit(2, 0.4);
    controller.zoom(-5);
    rig.resetView();
    advance(2);
    nearAll(cam.position, [0, 4.8, 4]);
    nearAll(cam.target, [0, 0, -8]);
    host.currentView = 'overview';
    rig.resetView();
    advance(2);
    nearAll(cam.target, [0, 0, 0]);
  });
});
