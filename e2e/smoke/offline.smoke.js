// @ts-check
/**
 * Release smoke, service worker (#279): first visit installs sw.js and
 * precaches the build; then the network goes away and a reload still boots.
 * Needs a production build on https (or localhost) — a dev server has no worker.
 */
import { test, expect, appUrl, boot, waitForEval } from './fixtures.js';

test('service-worker: first visit precaches, then an offline reload boots', async ({ page, context, smoke }) => {
  await boot(page, 'renderer=webgl2', 'webgl2');
  await waitForEval(page, async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg?.active?.state === 'activated' && !!navigator.serviceWorker.controller;
  }, { timeout: 180_000, what: 'an activated, controlling service worker' });
  // A page that was already loaded when the worker took over is not controlled
  // until the next navigation; the offline reload below is that navigation.
  const cache = await page.evaluate(async () => {
    const scope = (await navigator.serviceWorker.getRegistration())?.scope ?? '';
    const names = (await caches.keys()).filter((k) => k.startsWith('seg-lab:'));
    const sw = await (await fetch('./sw.js', { cache: 'no-store' })).text();
    const urls = JSON.parse(/const PRECACHE_URLS = (\[[\s\S]*?\]);/.exec(sw)?.[1] ?? '[]');
    const cached = names.length ? (await (await caches.open(names[0])).keys()).length : 0;
    return { scope, names, precache: urls.length, cached };
  });
  smoke.fact('service worker', cache);
  expect(cache.scope).toBe(appUrl());
  expect(cache.names.length, `seg-lab caches: ${cache.names.join(', ')}`).toBeGreaterThanOrEqual(1);
  expect(cache.precache).toBeGreaterThan(20);
  expect(cache.cached, 'every precache URL is in the cache').toBe(cache.precache);
  expect(await page.evaluate(() => !!document.getElementById('pwaUpdateToast')), 'no update toast on a first install').toBe(false);
  await smoke.shot(page, 'online-first-visit');

  await context.setOffline(true);
  try {
    await page.goto(appUrl('renderer=webgl2'), { waitUntil: 'domcontentloaded', timeout: 120_000 });
    await boot(page, 'renderer=webgl2', 'webgl2', 180_000).catch(() => {});
    await waitForEval(page, () => window.currentRenderer === 'webgl2' && !!window.multiVisualizer, { timeout: 180_000, what: 'an offline boot from the precache' });
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller), 'the offline page is controlled by the worker').toBe(true);
    await smoke.shot(page, 'offline-reload');
  } finally {
    await context.setOffline(false);
  }
});
