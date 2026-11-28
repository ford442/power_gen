// @ts-check
/**
 * Release smoke, content flows (#279): share links, tours, the lazy analysis
 * panel, the Circuit Lab, telemetry export. Headless, `?renderer=webgl2`,
 * production bundle of a deployed URL.
 */
import { test, expect, appUrl, boot, waitForEval } from './fixtures.js';

test('share-link-v2: loadConfig → #lab2= link → boots in a fresh profile', async ({ page, smoke }) => {
  await boot(page, 'renderer=webgl2', 'webgl2');
  await waitForEval(page, () => !!window.multiVisualizer?.devices?.hall && !!window.lab, { timeout: 120_000, what: 'window.lab' });
  const result = await page.evaluate(() => window.lab.loadConfig({
    format: 'seg-lab', version: 1, schema: 'smoke',
    config: { mode: 'hall', look: 'lab', fieldCoupling: true, seed: 4242, layout: 'roschin', setpoints: { lorentzField: 0.8 } }
  }));
  expect(result.reloading).toBe(false);
  expect([...result.applied].sort()).toEqual(['fieldCoupling', 'layout', 'look', 'mode', 'seed', 'setpoints']);
  await waitForEval(page, () => location.hash.startsWith('#lab2='), { timeout: 30_000, what: 'a #lab2= hash' });

  const url = await page.evaluate(() => window.lab.shareLink());
  smoke.note(`share link: ${url.length} chars`);
  expect(url).toMatch(/#lab2=[zj][A-Za-z0-9_-]+$/);
  expect(url, 'the link points at the deployed app, not a dev host').toContain(new URL(appUrl()).pathname);

  const tablet = await smoke.fresh();
  await tablet.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitForEval(tablet, () => window.currentRenderer === 'webgl2' && window.multiVisualizer?.currentView === 'hall' && !!window.lab, { timeout: 180_000, what: 'the link to boot the hall bench' });
  const booted = await tablet.evaluate(() => ({
    look: window.multiVisualizer.lightingLook,
    seed: window.lab.config().seed,
    field: window.multiVisualizer.fieldNetwork?.couplingEnabled,
    sources: window.lab.sources().mode
  }));
  expect(booted).toEqual({ look: 'lab', seed: 4242, field: true, sources: 'hash' });
  await smoke.shot(tablet, 'fresh-profile-from-link');
});

test('share-link-v1: an old #lab=v1 link still loads', async ({ page, smoke }) => {
  await page.goto(appUrl('renderer=webgl2#lab=v1;mode=transformer;layout=roschin;heron=tower'), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitForEval(page, () => window.currentRenderer === 'webgl2' && window.multiVisualizer?.currentView === 'transformer' && !!window.lab, { timeout: 180_000, what: 'the v1 link to open the transformer bench' });
  const s = await page.evaluate(() => {
    const v = window.multiVisualizer;
    const src = window.lab.sources();
    return { layout: v.getSEGLayoutPreset?.() ?? v.segLayoutPreset, heron: v.heronLayoutPreset, sources: [src.mode, src.layout, src.heronLayout] };
  });
  expect(s).toEqual({ layout: 'roschin', heron: 'tower', sources: ['hash', 'hash', 'hash'] });
  await smoke.shot(page, 'v1-link');
});

test('lab-json-drop: a dropped .lab.json loads; a junk #lab2= is ignored', async ({ page, smoke }) => {
  await page.goto(appUrl('renderer=webgl2#lab2=zNOT-A-REAL-PAYLOAD'), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitForEval(page, () => window.currentRenderer === 'webgl2' && !!window.multiVisualizer?.devices?.transformer && !!window.lab, { timeout: 120_000, what: 'boot despite a junk link' });
  const taken = await page.evaluate(() => {
    const file = new File([JSON.stringify({ format: 'seg-lab', version: 1, schema: 'x', config: { mode: 'transformer', heronLayout: 'tower' } })], 'bench.lab.json', { type: 'application/json' });
    const dt = new DataTransfer();
    dt.items.add(file);
    return !document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  expect(taken, 'the drop listener took the file').toBe(true);
  await waitForEval(page, () => window.multiVisualizer?.currentView === 'transformer' && window.multiVisualizer?.heronLayoutPreset === 'tower', { timeout: 180_000, what: 'the dropped file to apply' });
  await smoke.shot(page, 'after-drop');
});

test('tour: the hall tour plays and focuses its bench', async ({ page, smoke }) => {
  await boot(page, 'renderer=webgl2', 'webgl2');
  await page.evaluate(() => window.startHallTour());
  await waitForEval(page, () => window.hallTour?.playing === true, { timeout: 120_000, what: 'the hall tour to play' });
  const snap = await page.evaluate(() => {
    const overlay = [...document.querySelectorAll('#seg-tour-overlay')].find((el) => el instanceof HTMLElement && el.style.display !== 'none');
    return { steps: window.hallTour?.steps?.length ?? 0, view: window.multiVisualizer?.currentView, title: overlay?.firstChild?.textContent ?? '' };
  });
  smoke.fact('tour', snap);
  expect(snap.steps).toBeGreaterThanOrEqual(4);
  expect(snap.view).toBe('hall');
  expect(snap.title).toMatch(/strip, a current/i);
  await smoke.shot(page, 'hall-tour-step-1');
});

test('analysis: the lazy analysis panel draws two runs and a fit', async ({ page, smoke }) => {
  await boot(page, 'renderer=webgl2', 'webgl2');
  await waitForEval(page, () => typeof window.openAnalysis === 'function' && !!window.analysisRuns, { timeout: 60_000, what: 'window.openAnalysis' });
  const ids = await page.evaluate(() => {
    const mk = (id, title, k) => ({
      id, experimentId: 'smoke-lorentz-linearity', title, startedAt: new Date().toISOString(), runner: 'offline', backend: 'js', hz: 50,
      columns: ['t', 'lorentzFieldT', 'lorentzForceN'],
      rows: Array.from({ length: 64 }, (_, i) => [i / 50, i / 64, k * (i / 64) + 0.1 + 0.05 * Math.sin(3 * i)]),
      plots: [{ x: 'lorentzFieldT', y: 'lorentzForceN', fit: 'linear' }],
      expects: [{ label: 'fit', pass: true, measured: { r2: 0.999 }, condition: 'r2 > 0.98' }]
    });
    window.analysisRuns.addRun(mk('smoke-ref', 'reference', 2.5));
    window.analysisRuns.addRun(mk('smoke-mine', 'mine', 2.4));
    return ['smoke-mine', 'smoke-ref'];
  });
  await page.evaluate((runIds) => { void window.openAnalysis(runIds); }, ids);
  await waitForEval(page, () => !!document.querySelector('#analysis-panel:not([hidden]) .uplot canvas'), { timeout: 180_000, what: 'the uPlot canvas' });
  const xy = await page.evaluate(() => {
    const canvas = /** @type {HTMLCanvasElement} */ (document.querySelector('#analysis-panel .uplot canvas'));
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted++;
    return { painted, fit: document.querySelector('#analysis-panel .analysis-fit')?.textContent ?? '', disclaimer: document.querySelector('#analysis-panel .analysis-disclaimer')?.textContent ?? '' };
  });
  expect(xy.painted, 'uPlot drew its axes and points').toBeGreaterThan(500);
  expect(xy.fit).toMatch(/R² = 0\.99\d{3}/);
  expect(xy.disclaimer).toBe('Simulated — not metrology');
  await smoke.shot(page, 'analysis-panel');
  await page.keyboard.press('Escape');
  await waitForEval(page, () => document.getElementById('analysis-panel')?.hidden === true, { timeout: 15_000, what: 'Esc to close the panel' });
});

test('circuit: ?circuit=transformer-bridge-rc&mode=transformer opens the wired bench', async ({ page, smoke }) => {
  await boot(page, 'renderer=webgl2&mode=transformer&circuit=transformer-bridge-rc', 'webgl2');
  await waitForEval(page, () => {
    const el = document.querySelector('.circuit-panel');
    return !!el && el.getBoundingClientRect().width > 0;
  }, { timeout: 180_000, what: 'the Circuit Lab panel' });
  await page.evaluate(() => window.segOperator?.start?.());
  await waitForEval(page, () => (document.querySelector('.circuit-status')?.textContent ?? '').trim().length > 0, { timeout: 120_000, what: 'a circuit status line' });
  const s = await page.evaluate(() => ({
    status: document.querySelector('.circuit-status')?.textContent?.trim() ?? '',
    title: document.querySelector('.circuit-panel h2')?.textContent ?? '',
    parts: document.querySelectorAll('.circuit-panel svg [data-id], .circuit-panel svg g').length,
    scope: !!document.querySelector('.circuit-panel canvas.circuit-scope'),
    view: window.multiVisualizer?.currentView
  }));
  smoke.fact('circuit', s);
  expect(s.view).toBe('transformer');
  expect(s.scope).toBe(true);
  expect(s.parts, 'the example drew its parts').toBeGreaterThan(3);
  expect(s.status, 'the solver did not detach').not.toMatch(/singular|did not converge|detached|error|needs.*wasm/i);
  await smoke.shot(page, 'circuit-lab');
});

test('telemetry-export: record, then download a CSV with rows', async ({ page, smoke }) => {
  await boot(page, 'renderer=webgl2', 'webgl2');
  await page.evaluate(() => document.getElementById('telemetryRecordBtn').click());
  await waitForEval(page, () => window.telemetryHub.getRecordedRows().length >= 3, { timeout: 180_000, what: '3 recorded samples' });
  await page.evaluate(() => document.getElementById('telemetryRecordBtn').click());
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.evaluate(() => document.getElementById('telemetryCsvBtn').click())
  ]);
  const name = download.suggestedFilename();
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  const lines = Buffer.concat(chunks).toString('utf8').trim().split(/\r?\n/);
  smoke.fact('csv', { name, lines: lines.length, header: lines[0]?.slice(0, 160) });
  expect(name).toMatch(/\.csv$/);
  expect(lines.length, 'a header and at least 3 rows').toBeGreaterThanOrEqual(4);
  expect(lines[0]).toMatch(/\bt\b|time/i);
  expect(await page.evaluate(() => document.getElementById('telemetryExportStatus')?.textContent ?? '')).toMatch(/Downloaded CSV/);
  await smoke.shot(page, 'after-csv');
});
