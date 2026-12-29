// @ts-check
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { benchmarkProblems } from '../src/benchmark/benchmark-report.js';
import { gotoWebGL2, trackPageErrors, waitForEval } from './helpers.js';

test('Run benchmark: two views, a table, a JSON file, and the lab as it was', async ({ page }) => {
  const { pageErrors } = trackPageErrors(page);
  await gotoWebGL2(page);
  await waitForEval(page, () => !!window.labTimeline && typeof window.runBenchmark === 'function', { timeout: 60_000 });

  const state = () => page.evaluate(() => {
    const { session } = window.multiVisualizer;
    const { position, transitionActive } = session.camera.camera;
    return {
      view: session.currentView, paused: session.clock.paused, fixedStep: session.clock.fixedStep, transitionActive,
      status: window.segOperator.status, drive: window.segOperator.targetDrive, solarOn: session.devicesEnabled.solar,
      speed: document.getElementById('speedControl').value, position: position.map((x) => Math.round(x * 1e6)),
      recording: session.timeline === window.labTimeline
    };
  });
  await page.evaluate(() => {
    window.setMode('peltier');
    window.segOperator.targetDrive = 0.8;
    window.multiVisualizer.session.devicesEnabled.solar = false;
    document.getElementById('speedControl').value = '61';
    window.multiVisualizer.session.clock.setPaused(true);
  });
  await waitForEval(page, () => !window.multiVisualizer.session.camera.camera.transitionActive);
  const before = await state();

  await page.evaluate(() => document.getElementById('graphicsSettingsBtn').click());
  await waitForEval(page, () => !!document.getElementById('gfx-benchmark'));
  await page.evaluate(() => {
    document.getElementById('gfx-bench-scope').value = 'quick';
    document.getElementById('gfx-benchmark').click();
  });
  await waitForEval(page, () => !!document.querySelector('#benchmark-table, #benchmark-error'), { timeout: 120_000 });

  const rows = await page.evaluate(() => [...document.querySelectorAll('#benchmark-table tbody tr')]
    .map((tr) => [...tr.children].map((td) => td.textContent)));
  expect(rows.map((r) => r.slice(0, 2))).toEqual([['overview', 'default'], ['peltier', 'default']]);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => document.getElementById('benchmark-download').click())
  ]);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(benchmarkProblems(report)).toEqual([]);
  expect(report.renderer).toBe('webgl2');
  for (const r of report.results) expect(r.medianMs).toBeGreaterThan(0);

  expect(await state()).toEqual(before);

  // Cancelling gives the lab back too.
  const cancelled = await page.evaluate(async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('stopped by the test')), 300);
    return window.runBenchmark({ signal: stop.signal }).then(() => 'finished', (e) => e.message);
  });
  expect(cancelled).toBe('stopped by the test');
  expect(await state()).toEqual(before);
  expect(pageErrors, `uncaught errors: ${pageErrors.join('; ')}`).toEqual([]);
});
