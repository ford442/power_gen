// @ts-check
/**
 * Edge cases (#281) against `vite preview` of a real build:
 *   npm run test:e2e:offline   (playwright.preview.config.js — builds first)
 *
 * Each ends in a working app or a visible, actionable message, never a silent
 * blank canvas. The inline boundary in index.html is what speaks; unit
 * coverage of its wording is scripts/tests/error-boundary.test.mjs, and the
 * rest of the list (clamped frame delta, numeric flags, blocked storage,
 * resize bursts) is scripts/tests/edge-cases.test.mjs. docs/PERFORMANCE.md
 * → Edge cases maps every case of the issue to its test.
 *
 * Mutating `dist/` is how a redeploy is simulated (vite preview serves it
 * live); every test restores what it touched.
 */
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { gotoWebGL2, trackPageErrors, waitForEval } from './helpers.js';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const chunk = (/** @type {string} */ prefix) => {
  const f = readdirSync(join(DIST, 'assets')).find((n) => n.startsWith(`${prefix}-`) && n.endsWith('.js'));
  if (!f) throw new Error(`no dist/assets/${prefix}-*.js — did the build change?`);
  return join(DIST, 'assets', f);
};

/** Frames the page has drawn (`__frames`), so "still drawing" is a measurement. */
const FRAME_COUNTER = () => {
  const w = /** @type {any} */ (window);
  w.__frames = 0;
  const raf = w.requestAnimationFrame.bind(w);
  w.requestAnimationFrame = (/** @type {FrameRequestCallback} */ cb) => raf((t) => { w.__frames++; cb(t); });
};

/**
 * Poll `fn(arg)` in the page until truthy (Node timers: a software rasteriser can starve in-page polling).
 * @param {import('@playwright/test').Page} page
 * @param {(arg: any) => unknown} fn
 * @param {any} [arg]
 * @param {number} [timeout]
 */
async function until(page, fn, arg, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    try { if (await page.evaluate(fn, arg)) return; } catch (err) { last = err; }
    await sleep(200);
  }
  throw new Error(`timed out after ${timeout} ms${last instanceof Error ? `: ${last.message}` : ''}\n${fn}`);
}

/** @param {import('@playwright/test').Page} page */
async function expectStillDrawing(page) {
  const before = await page.evaluate(() => /** @type {any} */ (window).__frames);
  await until(page, (n) => /** @type {any} */ (window).__frames > n + 2, before);
}
/** @param {import('@playwright/test').Page} page */
const boundary = (page) => page.evaluate(() => {
  const el = document.getElementById('app-error');
  return el ? { fatal: /** @type {HTMLElement} */ (el).dataset.fatal, text: el.textContent ?? '', reload: !!document.getElementById('app-error-reload') } : null;
});

test.describe('without a service worker', () => {
  test.use({ serviceWorkers: 'block' });
  test.beforeEach(async ({ page }) => { await page.addInitScript(FRAME_COUNTER); });

  test('WASM fetch fails: the benches still run, and the page says what is off', async ({ page }) => {
    const { pageErrors } = trackPageErrors(page);
    await page.route(/\.wasm(\?.*)?$/, (route) => route.abort('failed'));
    await gotoWebGL2(page);
    await waitForEval(page, () => document.getElementById('wasmStatus')?.textContent?.includes('failed') === true, { timeout: 120_000 });
    const notice = await page.evaluate(() => document.querySelector('[data-notice-id="wasm-failed"]')?.textContent ?? '');
    expect(notice).toMatch(/WebAssembly physics core could not be loaded/);
    expect(notice).toMatch(/Reload to try again/);
    expect(await page.evaluate(() => window.currentRenderer)).toBe('webgl2');
    expect(await boundary(page), 'a degraded boot is a notice, not an error card').toBeNull();
    await expectStillDrawing(page);
    expect(pageErrors, pageErrors.join('; ')).toEqual([]);
  });

  test('a lazy chunk answers 404: a banner with Reload, the app keeps running, Reload recovers', async ({ page }) => {
    await gotoWebGL2(page);
    await page.route(/\/assets\/analysis-panel-[^/]+\.js(\?.*)?$/, (route) => route.fulfill({ status: 404, body: 'gone' }));
    const failed = await page.evaluate(() => /** @type {any} */ (window).openAnalysis().then(() => 'opened', (/** @type {Error} */ e) => String(e.message)));
    expect(failed, 'the caller still sees the failure (the event is never prevented)').not.toBe('opened');
    await waitForEval(page, () => !!document.getElementById('app-error'), { timeout: 30_000 });
    const card = await boundary(page);
    expect(card?.fatal, 'a banner, not a blocking card: the app is running').toBe('0');
    expect(card?.text).toMatch(/Part of the lab could not be loaded|The lab was updated|offline/i);
    expect(card?.reload).toBe(true);
    await expectStillDrawing(page);

    await page.unroute(/\/assets\/analysis-panel-[^/]+\.js(\?.*)?$/);
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('#app-error-reload')]);
    await waitForEval(page, () => window.currentRenderer === 'webgl2', { timeout: 120_000 });
    expect(await boundary(page), 'the message is gone after Reload').toBeNull();
    const opened = await page.evaluate(() => /** @type {any} */ (window).openAnalysis().then(() => 'opened', (/** @type {Error} */ e) => String(e.message)));
    expect(opened).toBe('opened');
  });

  test('the entry chunk answers 404: a full-screen card, never a blank page; Reload recovers', async ({ page }) => {
    const entry = /\/assets\/index-[^/]+\.js(\?.*)?$/;
    await page.route(entry, (route) => route.fulfill({ status: 404, body: 'gone' }));
    await page.goto('/?renderer=webgl2', { waitUntil: 'domcontentloaded' });
    await waitForEval(page, () => !!document.getElementById('app-error'), { timeout: 60_000 });
    const card = await boundary(page);
    expect(card?.fatal).toBe('1');
    expect(card?.text).toMatch(/Part of the lab could not be loaded|The lab was updated/);
    expect(card?.reload).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.id), 'Reload has keyboard focus').toBe('app-error-reload');
    await page.screenshot({ path: 'test-results/error-boundary-fatal.png' });

    await page.unroute(entry);
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('#app-error-reload')]);
    await waitForEval(page, () => window.currentRenderer === 'webgl2', { timeout: 120_000 });
    expect(await boundary(page)).toBeNull();
  });

  test('the network drops mid-session: the next lazy chunk says so, the open bench keeps running, Reload recovers', async ({ page, context }) => {
    await gotoWebGL2(page);
    await context.setOffline(true);
    try {
      await page.evaluate(() => /** @type {any} */ (window).openAnalysis().catch(() => {}));
      await waitForEval(page, () => !!document.getElementById('app-error'), { timeout: 30_000 });
      await waitForEval(page, () => /offline|could not be loaded/i.test(document.getElementById('app-error')?.textContent ?? ''), { timeout: 15_000 });
      expect((await boundary(page))?.reload).toBe(true);
      await expectStillDrawing(page);
    } finally {
      await context.setOffline(false);
    }
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('#app-error-reload')]);
    await waitForEval(page, () => window.currentRenderer === 'webgl2', { timeout: 120_000 });
  });

  test('a redeploy under an open tab with no worker: the message says the lab was updated', async ({ page }) => {
    await gotoWebGL2(page);
    const panel = chunk('analysis-panel');
    const versionFile = join(DIST, 'version.json');
    const originalVersion = readFileSync(versionFile, 'utf8');
    try {
      // A new deploy: the old hashed chunk is gone, version.json names a newer commit.
      renameSync(panel, `${panel}.gone`);
      writeFileSync(versionFile, JSON.stringify({ ...JSON.parse(originalVersion), sha: 'f'.repeat(40) }));
      await page.evaluate(() => /** @type {any} */ (window).openAnalysis().catch(() => {}));
      await waitForEval(page, () => /The lab was updated/.test(document.getElementById('app-error')?.textContent ?? ''), { timeout: 30_000 });
      const card = await boundary(page);
      expect(card?.text).toMatch(/newer version was published/);
      expect(card?.reload).toBe(true);
      await page.screenshot({ path: 'test-results/error-boundary-updated.png' });
      await expectStillDrawing(page);
    } finally {
      if (existsSync(`${panel}.gone`)) renameSync(`${panel}.gone`, panel);
      writeFileSync(versionFile, originalVersion);
    }
  });

  for (const [label, init] of [
    ['blocked (a sandboxed frame / strict privacy mode)', () => {
      Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
    }],
    ['full', () => {
      Storage.prototype.setItem = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
    }]
  ]) {
    test(`localStorage ${label}: the lab boots, Lab-mode and renderer choices still work for the session`, async ({ page }) => {
      const { pageErrors } = trackPageErrors(page);
      await page.addInitScript(/** @type {() => void} */ (init));
      await gotoWebGL2(page);
      await page.evaluate(() => document.getElementById('labmode-lab')?.click());
      await waitForEval(page, () => window.getLabMode?.() === 'lab', { timeout: 60_000 });
      await page.evaluate(() => document.getElementById('labmode-showroom')?.click());
      await waitForEval(page, () => window.getLabMode?.() === 'showroom', { timeout: 60_000 });
      expect(await boundary(page), 'storage trouble is not an app error').toBeNull();
      await expectStillDrawing(page);
      expect(pageErrors, pageErrors.join('; ')).toEqual([]);
    });
  }

  test('rapid bench switching: 3 passes over every view without waiting, lands on the last one, no errors', async ({ page }) => {
    test.setTimeout(600_000);
    const { pageErrors } = trackPageErrors(page);
    await gotoWebGL2(page);
    const ids = await page.evaluate(() => ['overview', ...Object.keys(window.multiVisualizer.devices)]);
    expect(ids.length, ids.join(', ')).toBeGreaterThanOrEqual(17);
    await page.evaluate(async (views) => {
      const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
      for (let pass = 0; pass < 3; pass++) {
        for (const v of pass === 1 ? [...views].reverse() : views) { window.setMode(v); await wait(15); }
      }
    }, ids);
    const last = ids[ids.length - 1];
    await until(page, (v) => window.multiVisualizer?.currentView === v, last, 120_000);
    expect(await page.evaluate(() => window.multiVisualizer.currentView)).toBe(last);
    expect(await boundary(page)).toBeNull();
    await expectStillDrawing(page);
    expect(pageErrors, pageErrors.join('; ')).toEqual([]);
  });

  test('resize and rotation bursts: the canvas follows, the loop keeps going, no errors', async ({ page }) => {
    const { pageErrors } = trackPageErrors(page);
    await gotoWebGL2(page);
    for (const [w, h] of [[1280, 720], [390, 844], [844, 390], [1024, 768], [320, 568], [1280, 720], [600, 900], [800, 500]]) {
      await page.setViewportSize({ width: w, height: h });
      await sleep(40);
    }
    await sleep(500);
    const fit = await page.evaluate(() => {
      const c = /** @type {HTMLCanvasElement} */ (document.getElementById('gpuCanvas'));
      const r = c.getBoundingClientRect();
      return { cssW: Math.round(r.width), cssH: Math.round(r.height), w: c.width, h: c.height, dpr: window.devicePixelRatio };
    });
    expect(Math.abs(fit.w - fit.cssW * fit.dpr), JSON.stringify(fit)).toBeLessThanOrEqual(Math.max(2, fit.dpr * 2));
    expect(Math.abs(fit.h - fit.cssH * fit.dpr), JSON.stringify(fit)).toBeLessThanOrEqual(Math.max(2, fit.dpr * 2));
    expect(await boundary(page)).toBeNull();
    await expectStillDrawing(page);
    expect(pageErrors, pageErrors.join('; ')).toEqual([]);
  });

  test('the WebGL2 context is lost mid-run: a card says so, with Reload, and Reload rebuilds the scene', async ({ page }) => {
    await gotoWebGL2(page);
    await page.evaluate(() => {
      const gl = /** @type {HTMLCanvasElement} */ (document.getElementById('gpuCanvas')).getContext('webgl2');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    });
    await waitForEval(page, () => !!document.getElementById('webgpu-device-lost'), { timeout: 30_000 });
    const text = await page.evaluate(() => document.getElementById('webgpu-device-lost')?.textContent ?? '');
    expect(text).toMatch(/WebGL2 context lost/);
    expect(text).toMatch(/Reload/);
    await page.screenshot({ path: 'test-results/context-lost.png' });
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('#webgpu-device-lost-reload')]);
    await waitForEval(page, () => window.currentRenderer === 'webgl2', { timeout: 120_000 });
    expect(await page.evaluate(() => !!document.getElementById('webgpu-device-lost'))).toBe(false);
  });

  test('a tab backgrounded for 10 minutes: the first frame back steps the plant by at most a quarter second', async ({ page }) => {
    await gotoWebGL2(page);
    await page.evaluate(() => document.getElementById('startBtn')?.click());
    await waitForEval(page, () => Number(window.getRendererInfo?.()?.telemetry?.rpm ?? 0) > 0, { timeout: 120_000 });
    const jump = await page.evaluate(() => {
      const v = /** @type {any} */ (window).multiVisualizer;
      const before = v.simClock;
      v.render(v.lastFrameTime + 600_000); // what requestAnimationFrame hands over after 10 minutes hidden
      return { simulated: v.simClock - before, rpm: Number(window.getRendererInfo?.()?.telemetry?.rpm) };
    });
    expect(jump.simulated, `plant stepped ${jump.simulated} s`).toBeLessThanOrEqual(0.26);
    expect(Number.isFinite(jump.rpm) && jump.rpm >= 0 && jump.rpm < 1e6, `rpm ${jump.rpm}`).toBe(true);
    await expectStillDrawing(page);
  });
});

test.describe('with the service worker', () => {
  test.use({ serviceWorkers: 'allow' });

  test('a failed optional asset does not fail the install; an open tab survives a redeploy that removes its chunks', async ({ page, context }) => {
    test.setTimeout(900_000);
    const { pageErrors } = trackPageErrors(page);
    const panel = chunk('analysis-panel');
    const versionFile = join(DIST, 'version.json');
    const originalVersion = readFileSync(versionFile, 'utf8');
    try {
      // The recorder chunk is optional (fetched only when someone records). It answers 503 to the worker's
      // install — a route, not a missing file: `vite preview` answers a missing file with index.html and a 200.
      await context.route(/\/assets\/recorder-[^/]+\.js(\?.*)?$/, (route) => route.fulfill({ status: 503, body: 'down' }));
      await gotoWebGL2(page);
      await waitForEval(page, async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        return reg?.active?.state === 'activated' && !!navigator.serviceWorker.controller;
      }, { timeout: 240_000 });
      const cache = await page.evaluate(async () => {
        const text = await (await fetch('./sw.js', { cache: 'no-store' })).text();
        const urls = JSON.parse(/const PRECACHE_URLS = (\[[\s\S]*?\]);/.exec(text)?.[1] ?? '[]');
        const names = (await caches.keys()).filter((k) => k.startsWith('seg-lab:'));
        const have = (await (await caches.open(names[0])).keys()).map((r) => new URL(r.url).pathname.replace(/^\//, ''));
        return { urls, have };
      });
      const missing = cache.urls.filter((/** @type {string} */ u) => !cache.have.includes(u));
      expect(missing.map((/** @type {string} */ u) => u.replace(/-[\w-]{8}\.js$/, '-*.js')), 'only the removed optional file is missing').toEqual(['assets/recorder-*.js']);

      // A redeploy: the analysis chunk this tab has not loaded yet vanishes from the server, version.json moves on.
      renameSync(panel, `${panel}.gone`);
      writeFileSync(versionFile, JSON.stringify({ ...JSON.parse(originalVersion), sha: 'e'.repeat(40) }));
      const opened = await page.evaluate(() => /** @type {any} */ (window).openAnalysis().then(() => 'opened', (/** @type {Error} */ e) => String(e.message)));
      expect(opened, 'served from this tab\'s own precache, not the (now missing) network copy').toBe('opened');
      expect(await boundary(page)).toBeNull();
      expect(pageErrors, pageErrors.join('; ')).toEqual([]);
    } finally {
      if (existsSync(`${panel}.gone`)) renameSync(`${panel}.gone`, panel);
      writeFileSync(versionFile, originalVersion);
    }
  });
});
