/**
 * responsive-shell — what #280 changed that can be checked without a browser.
 *
 *   1. Focus camera: a narrow canvas backs the camera off, a landscape one does
 *      not, the back-off is capped, and a SEG layout's own framing is applied.
 *   2. Notices: no DOM → a safe no-op (boot code calls them unconditionally).
 *   3. Markup: panel handles sit outside the scrolling panels, the footer no
 *      longer calls every bench's telemetry "Battery", and nothing says
 *      "WebGPU" on both renderers.
 *   4. CSS: the compact breakpoint in TS and CSS is the same string.
 *
 * Usage: node --test scripts/tests/responsive-shell.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { bundleTs, ROOT } from '../test-harness.mjs';

const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('focus camera fits the canvas', () => {
  let MultiDeviceCamera;
  let applySegFraming;
  let DEVICE_CONFIG;
  before(async () => {
    const m = await bundleTs({
      contents: `import './src/devices/core/register-core.ts';
                 export { MultiDeviceCamera, applySegFraming } from './src/multi-device-camera.ts';
                 export { DEVICE_CONFIG } from './src/devices/device-config.ts';`,
      sourcefile: 'entry.ts'
    });
    ({ MultiDeviceCamera, applySegFraming, DEVICE_CONFIG } = m);
    globalThis.document = { getElementById: () => null };
  });
  after(() => { delete globalThis.document; });

  const cam = () => ({ position: [0, 0, 0], target: [0, 0, 0], transitionDuration: 1 });
  const distance = (c) => Math.hypot(...[0, 1, 2].map((i) => c.endPos[i] - c.endTarget[i]));

  const focus = (w, h) => {
    const c = cam();
    const v = { currentView: 'overview' };
    new MultiDeviceCamera({ clientWidth: w, clientHeight: h, width: w, height: h }, c, v).focusOnDevice('solar');
    return distance(c);
  };

  it('does not move a landscape camera', () => {
    assert.equal(focus(1600, 1000).toFixed(6), focus(1920, 1080).toFixed(6));
  });

  it('backs off on a portrait canvas, by at most 2.4x', () => {
    const wide = focus(1600, 1000);
    const phone = focus(390, 844);
    assert.ok(phone > wide * 1.5, `${phone} vs ${wide}`);
    const sliver = focus(40, 800);
    assert.ok(sliver <= wide * 2.4 + 1e-9, `${sliver} vs ${wide}`);
  });

  it('applies a SEG layout framing, and ignores a missing one', () => {
    const before = [...DEVICE_CONFIG.seg.cameraOffset];
    applySegFraming(null);
    applySegFraming({});
    assert.deepEqual(DEVICE_CONFIG.seg.cameraOffset, before);
    applySegFraming({ cameraOffset: [0, 9, 99] });
    assert.deepEqual(DEVICE_CONFIG.seg.cameraOffset, [0, 9, 99]);
    DEVICE_CONFIG.seg.cameraOffset = before;
  });
});

describe('lab notices', () => {
  it('are a no-op without a DOM', async () => {
    const { showLabNotice, clearLabNotice } = await bundleTs('src/lab-notice.ts');
    const h = showLabNotice('hello', 'warn');
    assert.equal(typeof h.dismiss, 'function');
    h.update('x');
    h.dismiss();
    clearLabNotice('nothing');
  });
});

describe('withLoadingNotice', () => {
  it('returns the result, and undefined (not a throw) when the chunk fails', async () => {
    const { withLoadingNotice } = await bundleTs('src/lab-notice.ts');
    assert.equal(await withLoadingNotice('a panel', async () => 42), 42);
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.equal(await withLoadingNotice('a panel', async () => { throw new Error('chunk 404'); }), undefined);
    } finally {
      console.warn = warn;
    }
  });
});

describe('markup and styles', () => {
  const html = read('src/index.html');

  it('keeps the panel handles outside the scrolling panels', () => {
    const main = html.indexOf('<div id="main">');
    const left = html.indexOf('<div id="left-panel">');
    for (const id of ['collapse-left', 'collapse-right']) {
      const at = html.indexOf(`id="${id}"`);
      assert.ok(at > main && at < left, `${id} must come before #left-panel, inside #main`);
    }
  });

  it('names things honestly', () => {
    assert.ok(!html.includes('Battery:'), 'telemetry footer is not a battery');
    assert.ok(!html.includes('SEG WebGPU v2.0'));
    assert.ok(!html.includes('WebGPU Compute Shader Physics'));
  });

  it('shares one compact breakpoint between TS and CSS', () => {
    const q = /COMPACT_QUERY = '([^']+)'/.exec(read('src/seg-operator-panel.ts'))?.[1];
    assert.ok(q, 'COMPACT_QUERY not found');
    assert.ok(read('src/styles/seg-responsive.css').includes(`@media ${q}`), `seg-responsive.css lacks @media ${q}`);
  });

  it('keeps every font-size at 11 px or more', () => {
    for (const f of ['seg-operator-panel', 'seg-dashboard-layout', 'seg-operator-chrome', 'seg-overlays', 'seg-responsive']) {
      for (const m of read(`src/styles/${f}.css`).matchAll(/font-size: ?([0-9.]+)(rem|px)/g)) {
        const px = m[2] === 'rem' ? Number(m[1]) * 16 : Number(m[1]);
        assert.ok(px >= 11, `${f}.css has font-size ${m[0]}`);
      }
    }
  });
});
