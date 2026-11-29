// @ts-check
/**
 * Release smoke, WebGPU (#279): the primary renderer. Headed Chromium on
 * SwiftShader by default; `--real-gpu` (SMOKE_REAL_GPU=1) uses the machine's
 * GPU and records the adapter — the owner's pass.
 */
import { test, expect, boot, framesNow, waitForEval, SMOKE_SHA } from './fixtures.js';

/** Which adapter the page got — the one fact a "real GPU" pass is about. */
async function adapterFacts(page) {
  return page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return null;
    const i = adapter.info ?? {};
    return {
      vendor: i.vendor ?? '', architecture: i.architecture ?? '', device: i.device ?? '', description: i.description ?? '',
      isFallbackAdapter: adapter.isFallbackAdapter ?? i.isFallbackAdapter ?? null,
      features: [...adapter.features].length
    };
  });
}

test('boot-webgpu: the default boot submits frames with no GPU error', async ({ page, smoke }) => {
  await boot(page, '', 'webgpu');
  // A webgpu-only run (the owner's real-GPU pass) skips the `identity` flow: say which build this was.
  const build = await page.evaluate(() => window.getRendererInfo?.()?.build ?? null);
  smoke.fact('build', build);
  expect(build?.sha, `the page's build stamp must be the expected commit ${SMOKE_SHA}`).toMatch(new RegExp(`^${SMOKE_SHA}`));
  const adapter = await adapterFacts(page);
  smoke.fact('adapter', adapter);
  smoke.fact('user agent', await page.evaluate(() => navigator.userAgent));
  expect(adapter, 'a WebGPU adapter').toBeTruthy();
  const info = await page.evaluate(() => ({ probe: window.webgpuProbe?.ok, renderer: window.getRendererInfo?.()?.renderer, frames: window.getRendererInfo?.()?.frames ?? 0, lost: !!document.getElementById('webgpu-device-lost') }));
  expect(info).toMatchObject({ probe: true, renderer: 'webgpu', lost: false });
  expect(info.frames).toBeGreaterThan(0);
  await smoke.collector.readGpuErrors(page);
  await smoke.shot(page, 'overview');
});

test('benches-webgpu: the overview and all 16 benches focus and draw', async ({ page, smoke }) => {
  await boot(page, '', 'webgpu');
  const ids = await page.evaluate(() => Object.keys(window.multiVisualizer.devices));
  smoke.fact('benches', ids);
  expect(ids.length, `registered benches: ${ids.join(', ')}`).toBeGreaterThanOrEqual(16);
  for (const view of ['overview', ...ids]) {
    await page.evaluate((v) => window.setMode(v), view);
    // Lazy pipeline tiers compile on first focus; "no tier still compiling" is the condition.
    await waitForEval(page, (v) => {
      const info = window.getRendererInfo?.();
      return info?.view === v && !Object.values(info.pipelineTiers?.states ?? {}).includes('compiling');
    }, { arg: view, timeout: 300_000, what: `view ${view} with no pipeline compiling` });
    const from = await framesNow(page);
    await waitForEval(page, (f) => (window.getRendererInfo?.()?.frames ?? 0) >= f, { arg: from + 3, timeout: 240_000, what: `3 frames in ${view}` });
    await smoke.collector.readGpuErrors(page);
    await smoke.shot(page, view);
  }
  const e = await smoke.collector.readGpuErrors(page);
  smoke.fact('gpu errors after every bench', e);
  expect(e?.uncaptured ?? 0).toBe(0);
});
