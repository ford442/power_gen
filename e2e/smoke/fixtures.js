// @ts-check
/**
 * Fixtures for the release smoke (#279): the page under test is a DEPLOYED URL,
 * not a local server. `npm run test:smoke -- --url … --sha …` (scripts/smoke.mjs)
 * sets SMOKE_URL / SMOKE_SHA / SMOKE_OUT.
 *
 * Every test gets `smoke`: a Collector (console / page / network / GPU errors,
 * one allowlist), `smoke.shot()` for evidence screenshots, `smoke.note()` for
 * report lines, `smoke.fresh()` for a second browser profile. After the test
 * body, the teardown writes <out>/flows/<project>__<flow>.json and FAILS the
 * test when any non-allowlisted event is left.
 *
 * Flow id = the test title up to the first ":" (the allowlist names flows by it).
 *
 * Self-test hook (docs/RELEASE.md): SMOKE_INJECT=exception | missing-asset |
 * server-error makes the smoke break on purpose, to show it goes red.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect } from '@playwright/test';
import { Collector, describeEvents, loadAllowlist } from './collector.js';

export { expect };

/** The deployed URL, normalised to end in "/". */
export const SMOKE_URL = (() => {
  const raw = process.env.SMOKE_URL;
  if (!raw) throw new Error('SMOKE_URL is not set — run `npm run test:smoke -- --url <deployed URL> --sha <sha>`');
  return raw.endsWith('/') ? raw : `${raw}/`;
})();
export const SMOKE_SHA = process.env.SMOKE_SHA ?? '';
export const OUT_DIR = process.env.SMOKE_OUT ?? 'smoke-results';
const INJECT = process.env.SMOKE_INJECT ?? '';

/** `appUrl('renderer=webgl2#x')` → the deployed app with that query. */
export function appUrl(query = '') {
  const [q, hash] = query.split('#');
  return `${SMOKE_URL}${q ? `?${q.replace(/^\?/, '')}` : ''}${hash !== undefined ? `#${hash}` : ''}`;
}

/** @param {string} s */
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Counts animation frames the page ran (`window.__smokeFrames`): WebGL2's
 * getRendererInfo() has no frame counter, WebGPU's has, and "it is drawing"
 * should be asked the same way on both.
 */
const FRAME_COUNTER = () => {
  const w = /** @type {any} */ (window);
  w.__smokeFrames = 0;
  const raf = w.requestAnimationFrame.bind(w);
  w.requestAnimationFrame = (/** @type {FrameRequestCallback} */ cb) => raf((t) => { w.__smokeFrames++; cb(t); });
};

/** @param {import('@playwright/test').BrowserContext} context */
async function injectFault(context) {
  if (INJECT === 'exception') {
    await context.addInitScript(() => { setTimeout(() => { throw new Error('smoke self-test: injected exception'); }, 4000); });
  } else if (INJECT === 'missing-asset') {
    await context.route(/\/assets\/.*\.glb(\?.*)?$/, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'smoke self-test: asset removed' }));
  } else if (INJECT === 'server-error') {
    // The collector's retry is told the server is still down (see `retryStatus` below).
    await context.route(/\/assets\/.*\.glb(\?.*)?$/, (route) => route.fulfill({ status: 503, contentType: 'text/plain', body: 'smoke self-test: server error' }));
  } else if (INJECT === 'transient-5xx') {
    // Each .glb answers 503 once, then really: the retry recovers, the report lists it, the flow passes.
    const failed = new Set();
    await context.route(/\/assets\/.*\.glb(\?.*)?$/, (route) => {
      const u = route.request().url();
      if (failed.has(u)) return route.continue();
      failed.add(u);
      return route.fulfill({ status: 503, contentType: 'text/plain', body: 'smoke self-test: transient server error' });
    });
  } else if (INJECT) {
    throw new Error(`SMOKE_INJECT=${INJECT}: unknown (exception | missing-asset | server-error | transient-5xx)`);
  }
}

export const test = base.extend({
  smoke: async ({ page, context, browser }, use, testInfo) => {
    const flow = testInfo.title.split(':')[0].trim();
    const project = testInfo.project.name;
    const started = Date.now();
    const collector = new Collector({ flow, appHost: new URL(SMOKE_URL).host, allowlist: loadAllowlist(),
      ...(INJECT === 'server-error' ? { retryStatus: async () => 503 } : {}) });
    /** @type {string[]} */
    const notes = [];
    /** @type {string[]} */
    const shots = [];
    /** @type {Record<string, unknown>} */
    const facts = {};
    /** @type {import('@playwright/test').BrowserContext[]} */
    const extra = [];

    await injectFault(context);
    await context.addInitScript(FRAME_COUNTER);
    collector.watch(page, 'main');

    const api = {
      flow,
      collector,
      /** @param {string} line */
      note(line) { notes.push(line); },
      /** @param {string} key @param {unknown} value */
      fact(key, value) { facts[key] = value; },
      /**
       * Evidence screenshot of the deployed app.
       * @param {import('@playwright/test').Page} p
       * @param {string} name
       */
      async shot(p, name) {
        const rel = join('screenshots', project, `${flow}--${slug(name)}.png`);
        const abs = join(OUT_DIR, rel);
        mkdirSync(join(OUT_DIR, 'screenshots', project), { recursive: true });
        await p.screenshot({ path: abs, timeout: 120_000 });
        shots.push(rel);
        return rel;
      },
      /**
       * A second browser profile (another tablet): fresh storage, same watching.
       * @param {import('@playwright/test').BrowserContextOptions} [options]
       */
      async fresh(options = {}) {
        const ctx = await browser.newContext({ viewport: { width: 800, height: 500 }, ...options });
        extra.push(ctx);
        await injectFault(ctx);
        await ctx.addInitScript(FRAME_COUNTER);
        const p = await ctx.newPage();
        collector.watch(p, `fresh${extra.length}`);
        return p;
      }
    };
    await use(api);

    // ── teardown: settle, write the flow record, then judge ──
    await collector.settle();
    for (const ctx of extra) await ctx.close().catch(() => {});
    const { fatal, allowlisted, transient, warnings } = collector.result;
    const bodyFailed = testInfo.status !== undefined && testInfo.status !== 'passed' && testInfo.status !== 'skipped';
    const record = {
      flow, project, title: testInfo.title,
      status: testInfo.status === 'skipped' ? 'skipped' : bodyFailed || fatal.length ? 'failed' : 'passed',
      durationMs: Date.now() - started,
      url: SMOKE_URL,
      notes, facts, screenshots: shots,
      gpu: collector.gpu,
      counts: { fatal: fatal.length, allowlisted: allowlisted.length, transient: transient.length, warnings: warnings.length },
      events: collector.events,
      error: bodyFailed ? (testInfo.error?.message ?? '').split('\n').slice(0, 6).join('\n') : undefined
    };
    mkdirSync(join(OUT_DIR, 'flows'), { recursive: true });
    writeFileSync(join(OUT_DIR, 'flows', `${project}__${slug(flow)}.json`), `${JSON.stringify(record, null, 2)}\n`);
    expect(describeEvents(fatal), `${flow}: console / page / network / GPU events that are not allowlisted`).toEqual([]);
  }
});

/**
 * Poll a predicate inside the page with Node timers (a software-rendered page
 * can hold its main thread for seconds; Playwright's in-page polling starves).
 * @param {import('@playwright/test').Page} page
 * @param {(arg: any) => unknown} fn
 * @param {{ timeout?: number, intervalMs?: number, arg?: unknown, what?: string }} [opts]
 */
export async function waitForEval(page, fn, opts = {}) {
  const timeout = opts.timeout ?? 30_000;
  const deadline = Date.now() + timeout;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(fn, opts.arg)) return;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, opts.intervalMs ?? 250));
  }
  throw new Error(`timed out after ${timeout} ms waiting for ${opts.what ?? fn.toString().slice(0, 120)}${lastErr ? ` (last error: ${lastErr})` : ''}`);
}

/**
 * Open the app and wait until a renderer hook says it is up.
 * @param {import('@playwright/test').Page} page
 * @param {string} query
 * @param {'webgl2'|'webgpu'} renderer
 */
export async function boot(page, query, renderer, timeout = 180_000) {
  await page.goto(appUrl(query), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await waitForEval(page, (r) => {
    return window.currentRenderer === r && !!window.multiVisualizer && framesRendered() > 2;
    function framesRendered() { return window.getRendererInfo?.()?.frames ?? window.__smokeFrames ?? 0; }
  }, { arg: renderer, timeout, what: `${renderer} to render frames` });
}

/** Frames rendered so far (WebGPU: submitted frames; WebGL2: animation frames). */
export function framesNow(/** @type {import('@playwright/test').Page} */ page) {
  return page.evaluate(() => window.getRendererInfo?.()?.frames ?? window.__smokeFrames ?? 0);
}
