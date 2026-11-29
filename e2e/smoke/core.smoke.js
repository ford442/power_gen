// @ts-check
/**
 * Release smoke, flows that need no GPU (#279) — headless Chromium, the
 * explicit `?renderer=webgl2` path, against a deployed URL.
 *
 * Flow id = title up to the first ":" (e2e/smoke/fixtures.js). Each flow gets
 * the collector for free: any console error, page error, failed request,
 * HTTP >= 400, third-party request or GPU error that is not in
 * allowlist.json fails it.
 */
import { test, expect, appUrl, boot, framesNow, waitForEval, SMOKE_SHA, SMOKE_URL } from './fixtures.js';

const VIEW_TIMEOUT = 60_000;

/** Frames advance by `n` (the scene is drawing, not stuck). */
async function drawFrames(page, n = 3, timeout = 90_000) {
  const from = await framesNow(page);
  await waitForEval(page, (f) => (window.getRendererInfo?.()?.frames ?? window.__smokeFrames ?? 0) >= f, { arg: from + n, timeout, what: `${n} more frames` });
}

test('identity: the live build is the expected commit, and its WASM is loaded and fresh', async ({ page, smoke }) => {
  const res = await page.request.get(`${SMOKE_URL}version.json?t=${Date.now()}`, { failOnStatusCode: false });
  expect(res.status(), 'GET version.json').toBe(200);
  const version = await res.json();
  smoke.fact('version.json', version);
  expect(SMOKE_SHA, 'SMOKE_SHA (--sha) must be set').toMatch(/^[0-9a-f]{7,40}$/);
  expect(version.sha, `live version.json sha (${version.sha}) must be the expected commit ${SMOKE_SHA}`).toMatch(new RegExp(`^${SMOKE_SHA}`));
  expect(version.dirty, 'a release is built from a clean commit').not.toBe(true);

  await boot(page, 'renderer=webgl2', 'webgl2');
  const seen = await page.evaluate(() => ({
    info: window.getRendererInfo?.()?.build ?? null,
    meta: document.querySelector('meta[name="build-sha"]')?.getAttribute('content') ?? null
  }));
  smoke.fact('page build', seen);
  expect(seen.meta, 'the page the browser got carries the same stamp as version.json').toBe(version.sha);
  expect(seen.info?.sha).toBe(version.sha);
  expect(seen.info?.dev, 'a production build, not a dev server').toBe(false);

  await waitForEval(page, () => document.getElementById('wasmStatus')?.textContent !== 'WASM…', { timeout: 120_000, what: 'the WASM badge to settle' });
  const wasm = await page.evaluate(() => ({
    text: document.getElementById('wasmStatus')?.textContent ?? '',
    cls: document.getElementById('wasmDot')?.className ?? '',
    tip: document.getElementById('wasm-badge')?.title ?? ''
  }));
  smoke.fact('wasm badge', wasm);
  expect(wasm.text, `WASM badge says "${wasm.text}" (${wasm.tip})`).toBe('WASM ✓');
  expect(wasm.cls).toContain('loaded');
  expect(wasm.cls, `sim_core.wasm is stale: ${wasm.tip}`).not.toContain('stale');
  await smoke.shot(page, 'build-and-wasm-badge');
});

test('boot-webgl2: explicit WebGL2 boots the overview and keeps drawing', async ({ page, smoke }) => {
  await boot(page, 'renderer=webgl2', 'webgl2');
  await drawFrames(page, 5);
  const s = await page.evaluate(() => ({
    renderer: window.currentRenderer,
    view: window.multiVisualizer?.currentView,
    canvas: document.getElementById('gpuCanvas')?.getAttribute('data-renderer'),
    badge: document.getElementById('renderer-badge')?.textContent?.trim(),
    hardFail: !!document.getElementById('webgpu-hard-fail')
  }));
  expect(s.renderer).toBe('webgl2');
  expect(s.hardFail, 'no hard-fail card when WebGL2 is asked for').toBe(false);
  smoke.fact('overview', s);
  await smoke.shot(page, 'overview');
});

test('no-webgpu-card: the card shows, dismisses, and "Reload with WebGL2" boots', async ({ page, smoke }) => {
  // No WebGPU at all, on any machine — a GPU box would otherwise get an adapter here.
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true }); });
  await page.goto(appUrl(), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  const card = page.locator('#webgpu-hard-fail');
  await expect(card).toBeVisible({ timeout: 60_000 });
  expect(await page.evaluate(() => window.webgpuProbe?.ok)).toBe(false);
  expect(await page.evaluate(() => window.currentRenderer), 'no silent WebGL2 rescue').toBeFalsy();
  await smoke.shot(page, 'card');

  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(page.locator('#sim-unavailable-note')).toContainText(/Simulation unavailable/);
  await smoke.shot(page, 'dismissed');

  await page.locator('#renderer-badge').click();
  await expect(card).toBeVisible();
  const reload = card.locator('[data-hard-fail-action="webgl2"]');
  await expect(reload).toContainText(/WebGL2/);
  smoke.note(`opt-in button reads: "${(await reload.innerText()).trim()}"`);
  await Promise.all([page.waitForURL(/renderer=webgl2/, { timeout: 60_000 }), reload.click()]);
  await boot(page, 'renderer=webgl2', 'webgl2');
  await expect(page.locator('#renderer-badge')).toHaveText(/WebGL2 mode/);
  await smoke.shot(page, 'after-reload-with-webgl2');
});

test('operator: Spin-up gives RPM > 0, then E-stop and Reset', async ({ page, smoke }) => {
  const t0 = Date.now();
  const lap = (/** @type {string} */ what) => smoke.note(`${((Date.now() - t0) / 1000).toFixed(1)} s  ${what}`);
  await boot(page, 'renderer=webgl2', 'webgl2');
  lap('booted');
  const rpm = () => page.evaluate(() => Number(window.getRendererInfo?.()?.telemetry?.rpm ?? 0));
  const status = () => page.evaluate(() => document.getElementById('status')?.textContent?.trim() ?? '');
  expect(await status()).toBe('STANDBY');

  // DOM clicks, not pointer events: a software-rendered page holds its main
  // thread for seconds per frame, and a pointer click waits for it each time.
  const press = (/** @type {string} */ id) => page.evaluate((i) => document.getElementById(i)?.click(), id);
  await press('startBtn');
  await waitForEval(page, () => Number(window.getRendererInfo?.()?.telemetry?.rpm ?? 0) > 0, { timeout: 120_000, what: 'RPM > 0 after Spin-up' });
  lap('RPM > 0');
  const spun = await rpm();
  smoke.fact('rpm after spin-up', spun);
  smoke.fact('status while spinning', await status());
  expect(spun).toBeGreaterThan(0);
  await smoke.shot(page, 'spinning');

  await press('stopBtn');
  await waitForEval(page, () => !window.segOperator?.isRunning, { timeout: 30_000, what: 'E-stop to stop the plant' });
  lap('stopped');
  smoke.fact('status after E-stop', await status());
  expect(await status(), 'E-stop leaves STANDBY').not.toBe('STANDBY');

  await press('resetBtn');
  await waitForEval(page, () => document.getElementById('status')?.textContent?.trim() === 'STANDBY', { timeout: 30_000, what: 'Reset to STANDBY' });
  await waitForEval(page, () => Number(window.getRendererInfo?.()?.telemetry?.rpm ?? 0) < 1, { timeout: 60_000, what: 'RPM back to ~0 after Reset' });
  lap('reset');
  await smoke.shot(page, 'after-reset');
});

test('benches-webgl2: the overview and all 16 benches focus and draw', async ({ page, smoke }) => {
  await boot(page, 'renderer=webgl2', 'webgl2');
  const ids = await page.evaluate(() => Object.keys(window.multiVisualizer.devices));
  smoke.fact('benches', ids);
  expect(ids.length, `registered benches: ${ids.join(', ')}`).toBeGreaterThanOrEqual(16);
  for (const view of ['overview', ...ids]) {
    await page.evaluate((v) => window.setMode(v), view);
    await waitForEval(page, (v) => window.multiVisualizer?.currentView === v, { arg: view, timeout: VIEW_TIMEOUT, what: `view ${view}` });
    await drawFrames(page, 3);
    await smoke.shot(page, view);
  }
});

test('lab-modes: Showroom / Lab / Twin with ?mockHardware=1', async ({ page, smoke }) => {
  await boot(page, 'renderer=webgl2&mockHardware=1', 'webgl2');
  await waitForEval(page, () => window.multiVisualizer?.hardwareBridge?.isConnected === true, { timeout: 120_000, what: 'the mock hardware link' });
  for (const mode of ['showroom', 'lab', 'twin']) {
    await page.evaluate((m) => document.getElementById(`labmode-${m}`).click(), mode);
    await waitForEval(page, (m) => window.getLabMode?.() === m, { arg: mode, timeout: 60_000, what: `lab mode ${mode}` });
    const s = await page.evaluate(() => ({
      pressed: ['showroom', 'lab', 'twin'].filter((m) => document.getElementById(`labmode-${m}`)?.getAttribute('aria-pressed') === 'true'),
      param: new URL(location.href).searchParams.get('labMode'),
      sci: window.sciUI?.isVisible ?? null,
      bridge: window.multiVisualizer?.hardwareBridge?.isConnected
    }));
    expect(s.pressed).toEqual([mode]);
    expect(s.param).toBe(mode);
    expect(s.bridge, 'the mock link stays up across modes').toBe(true);
    if (mode === 'twin') expect(s.sci, 'Twin opens the residual gauges').toBe(true);
    await drawFrames(page, 2);
    await smoke.shot(page, mode);
  }
});
