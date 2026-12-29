#!/usr/bin/env node
/**
 * perf.mjs — `npm run test:perf -- --url <app URL>` (#281). Measures a *production build*, local
 * (`vite preview`) or deployed, and says pass or fail. Contract: docs/PERFORMANCE.md.
 *
 *   --url <url>             the app (required). http://localhost:4173/ or the deployed site
 *   --mode <list>           load,views,memory,soak — comma separated (default load,views,memory)
 *   --project <name>        webgl2 (headless, default) | webgpu (headed; SwiftShader unless --real-gpu)
 *   --real-gpu              the machine's GPU, 1920×1080; records the adapter; overview ≥ 45 FPS is enforced
 *   --check                 gate: exit 1 when a measurement breaks its limit (see below)
 *   --tolerance <x>         baseline slack for --check (default 0.10 = baseline + 10 %)
 *   --profile <name>        which baseline block applies (default: local | deployed from the URL)
 *   --write-baseline        write what was measured as the baseline for this profile (and machine)
 *   --write-floors          write 80 % of the measured per-view FPS as this adapter's floors
 *   --write-floors <file>   the same from the JSON of the app's Run benchmark button; no --url, no browser
 *   --runs <n>              load runs per scenario, median taken (default 3)
 *   --views-seconds <s>     frame sampling per view (default 3)
 *   --cycles <n>            memory cycles through every view (default 5)
 *   --soak-minutes <m>      soak length (default 30); --soak-sample-seconds <s> heap sample period (default 60)
 *   --query <qs>            extra query string for every page, e.g. "wasmPhysics=1"
 *   --out <dir>             results (default perf-results/): perf.json + PERF.md
 *
 * Gates under --check: transfer (gzip-equivalent kB, cold and warm) ≤ baseline + tolerance; first
 * frame ≤ baseline + tolerance *on a machine that has a baseline*; memory: heap after GC grows
 * < 10 % from cycle 2 to the last, live GPU buffers/textures equal; soak: no errors, flat heap;
 * FPS: overview ≥ 45 on --real-gpu and the floors stated for the adapter.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import {
  PROBES_SOURCE, adapterKey, defaultProfile, duplicateDownloads, floorsFromReport, fpsVerdict, loadVerdict, machineId, median,
  memoryVerdict, soakVerdict, topPasses, wireBytes
} from './lib/perf-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FILE = join(ROOT, 'config', 'perf-baseline.json');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const flag = (n) => argv.includes(`--${n}`);
const die = (m) => { console.error(`[perf] ${m}`); process.exit(2); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[perf] ${m}`);

export function parseArgs(args) {
  const get = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
  const url = get('url');
  if (!url) return { error: '--url <app URL> is required' };
  if (!/^https?:\/\//.test(url)) return { error: `--url must be http(s): ${url}` };
  const project = get('project', 'webgl2');
  if (!['webgl2', 'webgpu'].includes(project)) return { error: `--project is webgl2 or webgpu, not ${project}` };
  const modes = get('mode', 'load,views,memory').split(',').map((s) => s.trim()).filter(Boolean);
  const bad = modes.filter((m) => !['load', 'views', 'memory', 'soak'].includes(m));
  if (bad.length) return { error: `unknown --mode ${bad.join(',')} (load, views, memory, soak)` };
  const num = (n, d) => { const v = Number(get(n, d)); return Number.isFinite(v) && v > 0 ? v : NaN; };
  const o = {
    url: url.endsWith('/') ? url : `${url}/`, project, modes,
    runs: num('runs', 3), viewsSeconds: num('views-seconds', 3), cycles: num('cycles', 5),
    soakMinutes: num('soak-minutes', 30), soakSampleSeconds: num('soak-sample-seconds', 60), tolerance: Number(get('tolerance', 0.1))
  };
  for (const [k, v] of Object.entries(o)) if (typeof v === 'number' && !Number.isFinite(v)) return { error: `--${k} must be a positive number` };
  if (o.cycles < 3) return { error: '--cycles must be ≥ 3 (cycle 1 warms up; cycle 2 is the reference)' };
  return { opts: o };
}

// ────────────────────────────── browser ──────────────────────────────

const SOFTWARE = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'];
const REAL = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];

async function launch({ project, realGpu }) {
  const args = ['--js-flags=--expose-gc', ...(project === 'webgpu' ? (realGpu ? REAL : SOFTWARE) : []), ...(process.env.SMOKE_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])];
  return chromium.launch({ headless: project !== 'webgpu', args, ...(process.env.SMOKE_CHROMIUM ? { executablePath: process.env.SMOKE_CHROMIUM } : {}) });
}

/** Everything a context saw: failures, and every response with the bytes it cost. */
function collect(context) {
  const c = { errors: [], responses: [], pending: new Set(), clear() { c.responses.length = 0; c.errors.length = 0; }, async settle() { await Promise.race([Promise.all([...c.pending]), sleep(8000)]); } };
  context.on('requestfinished', (req) => {
    const job = (async () => {
      const res = await req.response();
      if (!res) return;
      // A body that never finishes (a stream the page keeps open) must not hold the whole report.
      const within = (p) => Promise.race([p.catch(() => null), sleep(8000).then(() => null)]);
      const sizes = (await within(req.sizes())) ?? { responseBodySize: 0, responseHeadersSize: 0 };
      const status = res.status();
      const body = status === 200 && sizes.responseBodySize > 0 ? await within(res.body()) : null;
      c.responses.push({
        url: req.url(), status, wireBody: sizes.responseBodySize, wireHeaders: sizes.responseHeadersSize,
        bytes: wireBytes({ contentType: res.headers()['content-type'], status, body, wireBody: sizes.responseBodySize, wireHeaders: sizes.responseHeadersSize })
      });
      if (status >= 400 && !/favicon/.test(req.url())) c.errors.push(`HTTP ${status} ${req.url()}`);
    })().finally(() => c.pending.delete(job));
    c.pending.add(job);
  });
  context.on('requestfailed', (req) => { if (!/net::ERR_ABORTED/.test(req.failure()?.errorText ?? '')) c.errors.push(`request failed ${req.url()} ${req.failure()?.errorText}`); });
  const hook = (page) => {
    page.on('pageerror', (e) => c.errors.push(`pageerror ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') c.errors.push(`console.error ${m.text().slice(0, 300)}`); });
  };
  context.on('page', hook);
  return c;
}

const newContext = (browser, o, sw) => browser.newContext({
  serviceWorkers: sw ? 'allow' : 'block',
  viewport: o.realGpu ? { width: 1920, height: 1080 } : { width: 1024, height: 640 }
}).then(async (ctx) => { await ctx.addInitScript(PROBES_SOURCE); return ctx; });

async function until(page, fn, arg, timeout, what) {
  const t0 = Date.now();
  for (;;) {
    if (await page.evaluate(fn, arg).catch(() => false)) return;
    if (Date.now() - t0 > timeout) throw new Error(`timed out (${timeout} ms) waiting for ${what}`);
    await sleep(100);
  }
}

const pageUrl = (o) => `${o.url}?renderer=${o.project}${o.query ? `&${o.query}` : ''}`;

async function boot(page, o) {
  await page.goto(pageUrl(o), { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await until(page, () => window.__perf?.firstFrame != null, null, 240_000, 'the first frame');
}

async function cdp(context, page) {
  const s = await context.newCDPSession(page);
  await s.send('Performance.enable');
  return s;
}

/** Heap (after forced GC), DOM nodes, listeners, and live GPU objects. */
async function memorySample(page, session) {
  for (let i = 0; i < 3; i++) await session.send('HeapProfiler.collectGarbage');
  await page.evaluate(() => window.gc?.());
  await sleep(400); // FinalizationRegistry callbacks run after the collection, in a later task
  await session.send('HeapProfiler.collectGarbage');
  const { usedSize } = await session.send('Runtime.getHeapUsage');
  const { metrics } = await session.send('Performance.getMetrics');
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  const gpu = await page.evaluate(() => window.__perf?.gpu?.() ?? null);
  return { heapBytes: usedSize, nodes: m.Nodes ?? null, listeners: m.JSEventListeners ?? null, gpu };
}

const viewIds = (page) => page.evaluate(() => ['overview', ...Object.keys(window.multiVisualizer.devices)]);
async function goView(page, view, settle) {
  await page.evaluate((v) => window.setMode(v), view);
  await until(page, (v) => window.multiVisualizer?.currentView === v, view, 90_000, `view ${view}`);
  await sleep(settle);
}

// ────────────────────────────── modes ──────────────────────────────

const kB = (b) => Math.round(b / 100) / 10;
const sum = (rs) => rs.reduce((s, r) => s + r.bytes, 0);
/** The five responses that cost the most — where a regression in transfer will be. */
const heaviest = (rs, base) => allResponses(rs, base).slice(0, 5);
/** Every response, heaviest first (perf.json only): diff two runs' lists to see what a change added to the boot. */
const allResponses = (rs, base) => [...rs].sort((a, b) => b.bytes - a.bytes).map((r) => ({ url: r.url.replace(base, ''), status: r.status, kB: kB(r.bytes) }));

async function loadOnce(browser, o, scenario) {
  const ctx = await newContext(browser, o, scenario === 'warm-sw');
  const col = collect(ctx);
  try {
    const first = await ctx.newPage();
    if (scenario === 'warm-sw') {
      await boot(first, o);
      await until(first, async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', null, 60_000, 'the service worker');
      log('  service worker active; waiting for the precache to settle');
      let last = -1;
      for (let i = 0, stable = 0; i < 120 && stable < 3; i++) { // precache finished = the cache stopped growing
        const n = await first.evaluate(async () => { let t = 0; for (const k of await caches.keys()) t += (await (await caches.open(k)).keys()).length; return t; });
        stable = n === last ? stable + 1 : 0;
        last = n;
        await sleep(1000);
      }
      log(`  precache settled at ${last} entries; collecting responses`);
      await col.settle();
      const settledKB = kB(sum(col.responses));
      const dups = duplicateDownloads(col.responses);
      await first.close();
      col.clear();
      log('  second visit');
      const page = await ctx.newPage();
      await boot(page, o);
      await sleep(2000);
      await col.settle();
      return { transferKB: kB(sum(col.responses)), heaviest: heaviest(col.responses, o.url), responses: allResponses(col.responses, o.url), ttffMs: await page.evaluate(() => window.__perf.firstFrame), requests: col.responses.length, firstVisitSettledKB: settledKB, duplicateDownloads: dups, errors: [...col.errors] };
    }
    if (scenario === 'warm') { await boot(first, o); await sleep(5000); await col.settle(); await first.close(); col.clear(); } // long enough for every boot-time request to have landed in the cache
    const page = scenario === 'warm' ? await ctx.newPage() : first;
    await boot(page, o);
    await sleep(2000);
    await col.settle();
    return { transferKB: kB(sum(col.responses)), heaviest: heaviest(col.responses, o.url), responses: allResponses(col.responses, o.url), ttffMs: await page.evaluate(() => window.__perf.firstFrame), requests: col.responses.length, errors: [...col.errors] };
  } finally { await ctx.close(); }
}

async function modeLoad(browser, o) {
  const out = {};
  for (const scenario of ['cold', 'warm', 'warm-sw']) {
    const runs = [];
    // One extra load per scenario, thrown away: the browser's own first start (shader / code caches,
    // process spawn) is not the app's load time, and it is what makes a first sample 2× the rest.
    for (let i = 0; i <= o.runs; i++) {
      const run = await loadOnce(browser, o, scenario);
      log(`load ${scenario} ${i === 0 ? 'warm-up (discarded)' : `${i}/${o.runs}`}: ${run.transferKB} kB, first frame ${Math.round(run.ttffMs)} ms`);
      if (i > 0) runs.push(run);
    }
    out[scenario] = {
      transferKB: median(runs.map((r) => r.transferKB)), heaviest: runs[0].heaviest, ttffMs: Math.round(median(runs.map((r) => r.ttffMs))), requests: runs[0].requests, responses: runs[0].responses,
      ttffRunsMs: runs.map((r) => Math.round(r.ttffMs)), errors: runs.flatMap((r) => r.errors),
      ...(runs[0].duplicateDownloads ? { firstVisitSettledKB: median(runs.map((r) => r.firstVisitSettledKB)), duplicateDownloads: runs[0].duplicateDownloads } : {})
    };
  }
  return out;
}

/** The app's own benchmark (src/benchmark/runner.ts) at one fixed tier, so this and the button measure the same thing. */
async function modeViews(page, o, col) {
  if (!(await page.evaluate(() => typeof window.runBenchmark === 'function'))) die('--mode views needs a build with window.runBenchmark()');
  const progress = (m) => { if (m.text().startsWith('[benchmark] ')) log(m.text().slice(12)); };
  page.on('console', progress);
  const report = await page.evaluate((seconds) => window.runBenchmark({
    tiers: ['high'], seconds, settleSeconds: 1.5,
    onProgress: ({ view, result }) => { if (result) console.info(`[benchmark] view ${view}: ${result.fps} FPS, p95 ${result.p95Ms} ms`); }
  }), o.viewsSeconds);
  page.off('console', progress);
  return { views: Object.fromEntries(report.results.map((x) => [x.view, x])), report, errors: [...col.errors] };
}

/** The rewind buffer's length during the memory cycles, s: shorter than one cycle, so it is full before cycle 1 ends. */
const MEMORY_REWIND_S = 5;

/**
 * The timeline keeps 300 s of history (docs/TIMELINE.md), so its heap grows for the first five
 * minutes by design — longer than the cycles take. Shorten the window; the ring still records and
 * evicts, so a segment it fails to drop still shows as growth.
 */
async function capRewind(page) {
  await until(page, () => !!window.labTimeline, null, 30_000, 'the rewind timeline');
  await page.evaluate((s) => { window.labTimeline.history.maxSeconds = s; }, MEMORY_REWIND_S);
}

async function modeMemory(page, o, session, col) {
  await capRewind(page);
  const ids = (await viewIds(page)).filter((v) => v !== 'overview');
  const cycles = [];
  for (let c = 1; c <= o.cycles; c++) {
    for (const view of ids) await goView(page, view, 400);
    await goView(page, 'overview', 800);
    cycles.push(await memorySample(page, session));
    log(`cycle ${c}/${o.cycles}: heap ${(cycles.at(-1).heapBytes / 1e6).toFixed(1)} MB, GPU ${JSON.stringify(cycles.at(-1).gpu)}`);
  }
  const verdict = memoryVerdict(cycles);
  // The cap reaches into the app: if it stops working, say that instead of reporting a leak.
  const rewindS = await page.evaluate(() => { const h = window.labTimeline.history; return h.end - h.start; });
  if (!(rewindS > 0 && rewindS <= MEMORY_REWIND_S + 2)) {
    verdict.ok = false;
    verdict.problems.push(`the rewind buffer holds ${rewindS.toFixed(1)} s, expected about ${MEMORY_REWIND_S}: the memory check could not cap it (capRewind)`);
  }
  return { views: ids.length + 1, cycles, rewindS, verdict, errors: [...col.errors] };
}

async function modeSoak(page, o, session, col) {
  await page.evaluate(() => document.getElementById('startBtn')?.click());
  const ids = await viewIds(page);
  const samples = [];
  const end = Date.now() + o.soakMinutes * 60_000;
  const t0 = Date.now();
  let next = Date.now();
  let k = 0;
  while (Date.now() < end) {
    if (Date.now() >= next) { // every sample: one forced GC, one reading
      const s = await memorySample(page, session);
      samples.push({ t: Math.round((Date.now() - t0) / 1000), heapBytes: s.heapBytes, gpu: s.gpu });
      log(`soak ${samples.at(-1).t} s: heap ${(s.heapBytes / 1e6).toFixed(1)} MB`);
      next += o.soakSampleSeconds * 1000;
    }
    await goView(page, ids[k++ % ids.length], 0); // the plant keeps running; the camera tours the benches
    await sleep(Math.min(15_000, Math.max(1000, o.soakSampleSeconds * 250)));
    const inPage = await page.evaluate(() => [...(window.segErrorBoundary?.entries ?? []).map((e) => `boundary ${e.kind ?? ''} ${String(e.detail ?? '').slice(0, 200)}`), ...(window.__gpuErrors?.messages ?? []).map((m) => `gpu ${String(m).slice(0, 200)}`)]);
    for (const e of inPage) if (!col.errors.includes(e)) col.errors.push(e);
  }
  const rpm = await page.evaluate(() => window.getRendererInfo?.()?.telemetry?.rpm ?? null);
  return { minutes: o.soakMinutes, samples, rpmAtEnd: rpm, verdict: soakVerdict(samples, col.errors), errors: [...col.errors] };
}

// ────────────────────────────── report ──────────────────────────────

function markdown(r) {
  const L = [`# Performance — ${r.url}`, '', `${r.project}${r.realGpu ? ' on a real GPU' : ' (software rasteriser: frame rates are for regressions, not for the claim)'} · profile \`${r.profile}\` · machine \`${r.machine}\` · ${r.when}`, ''];
  if (r.adapter) L.push(`Adapter: ${r.adapter}`, '');
  if (r.load) {
    L.push('## Load', '', '| scenario | transfer kB (gzip-equiv.) | first frame ms (runs) | requests |', '|---|---:|---:|---:|');
    for (const [k, v] of Object.entries(r.load)) L.push(`| ${k} | ${v.transferKB} | ${v.ttffMs} (${v.ttffRunsMs.join(' / ')}) | ${v.requests} |`);
    L.push('', 'Heaviest responses, cold: ' + r.load.cold.heaviest.map((h) => `\`${h.url}\` ${h.kB} kB`).join(', '));
    const sw = r.load['warm-sw'];
    if (sw?.firstVisitSettledKB != null) L.push('', `First visit with the service worker, settled: ${sw.firstVisitSettledKB} kB; resources fetched in full twice: ${sw.duplicateDownloads.length ? `${sw.duplicateDownloads.length} — ${sw.duplicateDownloads.slice(0, 5).map((d) => `${d.url.replace(r.url, '')} ×${d.n}`).join(', ')}${sw.duplicateDownloads.length > 5 ? ', …' : ''}` : 'none'}.`);
  }
  if (r.views) {
    L.push('', '## Per view', '', '| view | FPS | median ms | p95 ms | p99 ms | max ms | frames > 50 ms |', '|---|---:|---:|---:|---:|---:|---:|');
    for (const [k, v] of Object.entries(r.views.views)) L.push(`| ${k} | ${v.fps} | ${v.medianMs} | ${v.p95Ms} | ${v.p99Ms} | ${v.maxMs} | ${v.longFrames} |`);
  }
  if (r.memory) {
    L.push('', `## Memory — ${r.memory.cycles.length} cycles through ${r.memory.views} views`, '', '| cycle | heap after GC MB | DOM nodes | listeners | GPU live |', '|---:|---:|---:|---:|---|');
    r.memory.cycles.forEach((c, i) => L.push(`| ${i + 1} | ${(c.heapBytes / 1e6).toFixed(1)} | ${c.nodes} | ${c.listeners} | ${c.gpu ? JSON.stringify(c.gpu) : '—'} |`));
    L.push('', `Growth cycle 2 → ${r.memory.cycles.length}: ${r.memory.verdict.growth == null ? '—' : `${(r.memory.verdict.growth * 100).toFixed(1)} %`}`);
  }
  if (r.soak) {
    L.push('', `## Soak — ${r.soak.minutes} min, plant running (RPM at end: ${r.soak.rpmAtEnd})`, '', '| t s | heap after GC MB |', '|---:|---:|');
    for (const s of r.soak.samples) L.push(`| ${s.t} | ${(s.heapBytes / 1e6).toFixed(1)} |`);
    L.push('', `Heap growth (post-warm-up quarters): ${r.soak.verdict.growth == null ? '—' : `${(r.soak.verdict.growth * 100).toFixed(1)} %`}; errors: ${r.soak.errors.length}`);
  }
  L.push('', `## Verdict: ${r.ok ? 'PASS' : 'FAIL'}${r.check ? '' : ' (not gating: no --check)'}`, '');
  for (const p of r.problems) L.push(`- ✗ ${p}`);
  for (const n of r.notes) L.push(`- note: ${n}`);
  return `${L.join('\n')}\n`;
}

const readBaseline = () => (existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) : { profiles: {}, floors: {} });
const writeBaseline = (all) => { mkdirSync(dirname(BASELINE_FILE), { recursive: true }); writeFileSync(BASELINE_FILE, `${JSON.stringify(all, null, 2)}\n`); };

/** Merge a report's floors into the baseline: a run of a few views leaves the adapter's other floors alone. */
export function addFloors(all, report) {
  const { adapter, floors, source } = floorsFromReport(report);
  all.floors = { ...all.floors, [adapter]: { ...all.floors?.[adapter], ...floors } };
  all.floorSources = { ...all.floorSources, [adapter]: source };
  return { adapter, floors, source };
}

function importFloors(file) {
  let report;
  try { report = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { die(`${file}: ${e.message}`); }
  const all = readBaseline();
  let added;
  try { added = addFloors(all, report); } catch (e) { die(`${file}: ${e.message}`); }
  writeBaseline(all);
  log(`floors for "${added.adapter}" written: ${Object.entries(added.floors).map(([v, f]) => `${v} ${f}`).join(', ')}`);
  log(`measured at ${added.source.width}×${added.source.height}, build ${added.source.build ?? 'dev'}`);
  for (const tier of new Set(report.results.map((x) => x.tier))) {
    const top = topPasses(report.results, tier);
    if (top.length) log(`costliest passes at ${tier}: ${top.map((p) => `${p.pass} ${p.ms} ms`).join(', ')}`);
  }
}

async function main() {
  const floorsFile = opt('write-floors');
  if (floorsFile && !floorsFile.startsWith('--')) return importFloors(floorsFile);
  const { opts: o, error } = parseArgs(argv);
  if (error) die(error);
  o.realGpu = flag('real-gpu');
  o.query = opt('query');
  const needsDisplay = o.project === 'webgpu' && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  if (needsDisplay) {
    if (spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' }).error) die('no display and no xvfb-run (apt-get install xvfb): the webgpu project is headed');
    const r = spawnSync('xvfb-run', ['-a', '--server-args=-screen 0 1920x1080x24', process.execPath, fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  const profile = opt('profile', defaultProfile(o.url));
  const machine = machineId();
  const baselineAll = readBaseline();
  const baseline = baselineAll.profiles?.[profile];
  const browser = await launch(o);
  const r = { url: o.url, project: o.project, realGpu: o.realGpu, profile, machine, when: new Date().toISOString(), chromium: browser.version(), problems: [], notes: [], ok: true, check: flag('check') };
  const add = (v) => { if (!v.ok) r.ok = false; r.problems.push(...v.problems); r.notes.push(...v.notes); };
  try {
    if (o.modes.includes('load')) {
      r.load = await modeLoad(browser, o);
      if (flag('write-baseline')) r.notes.push('load verdict skipped: this run defines the baseline');
      else add(loadVerdict({ renderer: o.project, scenario: r.load, machine }, baseline, o.tolerance));
      for (const [k, v] of Object.entries(r.load)) {
        if (v.errors.length) { r.ok = false; r.problems.push(`${k}: ${v.errors.length} error(s), first: ${v.errors[0]}`); }
        if (v.duplicateDownloads?.length) { r.ok = false; r.problems.push(`${k}: ${v.duplicateDownloads.length} resource(s) downloaded in full twice, first: ${v.duplicateDownloads[0].url}`); }
      }
    }
    if (o.modes.some((m) => m !== 'load')) {
      const ctx = await newContext(browser, o, false);
      const col = collect(ctx);
      const page = await ctx.newPage();
      try {
        const session = await cdp(ctx, page);
        await boot(page, o);
        await sleep(2000);
        r.adapter = await page.evaluate(async () => { try { const a = await navigator.gpu?.requestAdapter(); const i = a?.info ?? (await a?.requestAdapterInfo?.()); return i ? [i.vendor, i.architecture, i.device, i.description].filter(Boolean).join(' ') : null; } catch { return null; } });
        if (o.modes.includes('views')) {
          r.views = await modeViews(page, o, col);
          const key = adapterKey(r.views.report.adapter);
          const floors = o.realGpu ? baselineAll.floors?.[key] : undefined;
          if (o.realGpu) add(fpsVerdict(r.views.views, floors));
          else r.notes.push('FPS floors are enforced only with --real-gpu: a software rasteriser says nothing about a user\'s frame rate');
          const from = floors && baselineAll.floorSources?.[key];
          const { width, height } = r.views.views.overview;
          if (from && (from.width !== width || from.height !== height)) r.notes.push(`the floors were measured at ${from.width}×${from.height}, this run at ${width}×${height}`);
          if (flag('write-floors')) {
            if (!o.realGpu) die('--write-floors needs --real-gpu, or a file from the Run benchmark button');
            try { addFloors(baselineAll, r.views.report); } catch (e) { die(e.message); }
          }
        }
        if (o.modes.includes('memory')) { r.memory = await modeMemory(page, o, session, col); add(r.memory.verdict); }
        if (o.modes.includes('soak')) { r.soak = await modeSoak(page, o, session, col); add(r.soak.verdict); }
        const errs = [...new Set(col.errors)];
        if (errs.length && !r.soak) { r.ok = false; r.problems.push(`${errs.length} console / page / network error(s), first: ${errs[0]}`); }
      } finally { await ctx.close(); }
    }
  } finally { await browser.close(); }

  if (flag('write-baseline') && r.load) {
    const p = (baselineAll.profiles[profile] ??= { transfer: {}, ttff: {} });
    p.transfer[o.project] = Object.fromEntries(Object.entries(r.load).map(([k, v]) => [k, v.transferKB]));
    (p.ttff[machine] ??= {})[o.project] = Object.fromEntries(Object.entries(r.load).map(([k, v]) => [k, v.ttffMs]));
    log(`baseline written for profile ${profile}, machine ${machine}`);
  }
  if (flag('write-baseline') || flag('write-floors')) writeBaseline(baselineAll);

  const out = resolve(opt('out', 'perf-results'));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'perf.json'), `${JSON.stringify(r, null, 2)}\n`);
  writeFileSync(join(out, 'PERF.md'), markdown(r));
  console.log(`\n${markdown(r)}`);
  log(`${r.ok ? 'PASS' : 'FAIL'}${r.check ? '' : ' (informational: pass --check to gate)'} — results in ${out}`);
  process.exit(flag('check') && !r.ok ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
