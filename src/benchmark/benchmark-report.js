/**
 * The benchmark's numbers: frame statistics, the report format, the tier
 * recommendation and the FPS floors derived from a report. Pure — no DOM, no
 * Node — because two programs share it: the in-app benchmark (runner.ts,
 * panel.ts) and `npm run test:perf` (scripts/lib/perf-lib.mjs re-exports it).
 * That is why it is plain JS: Node runs it unbuilt. docs/PERFORMANCE.md → Run benchmark.
 */

export const BENCHMARK_FORMAT = 'seg-benchmark';
export const BENCHMARK_VERSION = 1;
/** Fixed quality tiers, lightest first (WebGPU). WebGL2 has no tiers and reports `default`. */
export const BENCHMARK_TIERS = /** @type {const} */ (['low', 'high', 'ultra']);
/** The tier FPS floors are stated for: what `auto` gives a GPU that keeps up. */
export const FLOOR_TIER = 'high';

/**
 * @typedef {ReturnType<typeof frameStats>} FrameStats
 * @typedef {{ vendor: string, architecture: string, software: boolean }} BenchmarkAdapter
 * @typedef {FrameStats & {
 *   tier: string, view: string, width: number, height: number,
 *   cpuMs: number | null, gpuMs: number | null, gpuSamples: number, passes: Record<string, number>
 * }} BenchmarkResult `passes`: median GPU ms per frame-graph pass; empty without GPU timing.
 * @typedef {{ tier: string | null, reason: string }} Recommendation
 * @typedef {{
 *   format: string, version: number, when: string,
 *   build: { sha: string | null, builtAt: string | null },
 *   renderer: string, adapter: BenchmarkAdapter | null,
 *   canvas: { cssWidth: number, cssHeight: number, dpr: number },
 *   run: { seed: number, stepS: number, seconds: number, settleSeconds: number, gpuTiming: boolean },
 *   results: BenchmarkResult[], recommended: Recommendation
 * }} BenchmarkReport
 */

// ───────────────────────────── statistics ─────────────────────────────

/**
 * Linear interpolation (the "type 7" quantile).
 * @param {number[]} xs @param {number} p 0…100
 */
export function percentile(xs, p) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const h = ((s.length - 1) * p) / 100;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return s[lo] + (s[hi] - s[lo]) * (h - lo);
}

export const median = (/** @type {number[]} */ xs) => percentile(xs, 50);

/** @returns {number | null} */
const round = (/** @type {number} */ x, d = 1) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

/** Median to 0.01 ms, or null without samples. */
export const medianMs = (/** @type {number[]} */ xs) => round(median(xs), 2);

/**
 * Frame statistics from animation-frame timestamps (ms, DOMHighResTimeStamp).
 * `fps` is frames over wall time, which is what a person sees; `p95Ms` / `p99Ms` are the frame
 * times the slowest 5 % / 1 % of frames took (`p99Ms` is the "1 % low"); `longFrames` is how many
 * exceeded 50 ms.
 * @param {number[]} stamps
 */
export function frameStats(stamps) {
  /** @type {number[]} */
  const dts = [];
  for (let i = 1; i < stamps.length; i++) dts.push(stamps[i] - stamps[i - 1]);
  if (dts.length < 2) return { frames: stamps.length, fps: null, medianMs: null, p95Ms: null, p99Ms: null, maxMs: null, longFrames: 0 };
  const wall = stamps[stamps.length - 1] - stamps[0];
  return {
    frames: stamps.length,
    fps: round((dts.length * 1000) / wall),
    medianMs: round(median(dts)),
    p95Ms: round(percentile(dts, 95)),
    p99Ms: round(percentile(dts, 99)),
    maxMs: round(Math.max(...dts)),
    longFrames: dts.filter((d) => d > 50).length
  };
}

/**
 * GPU ms per pass, the median over the frames that ran it.
 * @param {Record<string, number>[]} samples one map per resolved frame
 */
export function passMedians(samples) {
  /** @type {Record<string, number[]>} */
  const by = {};
  for (const s of samples) for (const [pass, ms] of Object.entries(s)) (by[pass] ??= []).push(ms);
  /** @type {Record<string, number>} */
  const out = {};
  for (const [pass, xs] of Object.entries(by)) out[pass] = medianMs(xs) ?? 0;
  return out;
}

/**
 * The costliest passes of a tier: GPU ms averaged over its views (a view that does not run a pass
 * counts as 0 there).
 * @param {BenchmarkResult[]} results @param {string} tier
 */
export function topPasses(results, tier, n = 3) {
  const timed = results.filter((r) => r.tier === tier && r.gpuSamples > 0);
  /** @type {Record<string, number>} */
  const sum = {};
  for (const r of timed) for (const [pass, ms] of Object.entries(r.passes)) sum[pass] = (sum[pass] ?? 0) + ms;
  return Object.entries(sum)
    .map(([pass, ms]) => ({ pass, ms: round(ms / timed.length, 2) ?? 0 }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, n);
}

// ───────────────────────────── recommendation ─────────────────────────────

/** 60 FPS is enough on any display, as for auto-quality (src/auto-quality.ts, whose limits these are). */
const TARGET_MS = 1000 / 60;
/** On time below budget × this (55 FPS at 60 Hz). */
const ON_TIME = 1.1;
/** Share of the budget the GPU may fill. */
const GPU_BUSY = 0.8;
/** Slower than 24 FPS is rarely a display cap. */
const LIKELY_CAP_MS = 1000 / 24;

/**
 * The highest tier at which every measured view is on time.
 *
 * A display slower than 60 Hz holds an idle GPU at its own interval, so the budget is the fastest
 * median of the whole run when that is longer than 1/60 s.
 * @param {BenchmarkResult[]} results
 * @returns {Recommendation}
 */
export function recommendTier(results) {
  const tiers = BENCHMARK_TIERS.filter((t) => results.some((r) => r.tier === t));
  if (!tiers.length) return { tier: null, reason: 'This renderer has no quality tiers.' };
  const fastest = Math.min(...results.map((r) => r.medianMs ?? Infinity));
  const budget = fastest <= LIKELY_CAP_MS ? Math.max(TARGET_MS, fastest) : TARGET_MS;
  const fps = Math.round(1000 / budget);
  const onTime = (/** @type {BenchmarkResult} */ r) => r.medianMs !== null && r.medianMs <= budget * ON_TIME
    && (r.gpuMs === null || r.gpuMs <= budget * GPU_BUSY);
  for (const tier of [...tiers].reverse()) {
    const views = results.filter((r) => r.tier === tier);
    if (!views.every(onTime)) continue;
    const slowest = views.reduce((a, b) => ((b.medianMs ?? 0) > (a.medianMs ?? 0) ? b : a));
    return { tier, reason: `All ${views.length} measured views hold ${fps} FPS (slowest: ${slowest.view}, ${slowest.medianMs} ms).` };
  }
  const late = results.filter((r) => r.tier === tiers[0] && !onTime(r)).map((r) => r.view);
  return { tier: tiers[0], reason: `No measured tier holds ${fps} FPS in every view; this is the lightest (late: ${late.join(', ')}).` };
}

// ───────────────────────────── report ─────────────────────────────

/**
 * What is wrong with a report file; empty when it can be used.
 * @param {any} r parsed JSON from anywhere
 * @returns {string[]}
 */
export function benchmarkProblems(r) {
  if (!r || typeof r !== 'object' || r.format !== BENCHMARK_FORMAT) return [`not a benchmark file (format is not "${BENCHMARK_FORMAT}")`];
  if (r.version !== BENCHMARK_VERSION) return [`benchmark version ${r.version}, expected ${BENCHMARK_VERSION}`];
  /** @type {string[]} */
  const bad = [];
  /** @returns {boolean} */
  const isObject = (/** @type {any} */ x) => !!x && typeof x === 'object';
  const isText = (/** @type {unknown} */ x) => typeof x === 'string';
  const isPositive = (/** @type {unknown} */ x) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  const isMs = (/** @type {unknown} */ x) => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0);
  if (!isText(r.when) || Number.isNaN(Date.parse(r.when))) bad.push('when is not a date');
  if (r.renderer !== 'webgpu' && r.renderer !== 'webgl2') bad.push('renderer is not webgpu or webgl2');
  if (!isObject(r.build) || !(r.build.sha === null || isText(r.build.sha))) bad.push('build.sha is missing');
  if (r.adapter !== null && !(isObject(r.adapter) && isText(r.adapter.vendor) && isText(r.adapter.architecture)
    && typeof r.adapter.software === 'boolean')) bad.push('adapter is not { vendor, architecture, software } or null');
  if (!isObject(r.canvas) || !['cssWidth', 'cssHeight', 'dpr'].every((k) => isPositive(r.canvas[k]))) bad.push('canvas size is missing');
  if (!isObject(r.run) || !isPositive(r.run.seconds) || !isPositive(r.run.stepS)) bad.push('run settings are missing');
  if (!isObject(r.recommended) || !isText(r.recommended.reason)) bad.push('recommended is missing');
  if (!Array.isArray(r.results) || !r.results.length) return [...bad, 'results are empty'];
  const seen = new Set();
  r.results.forEach((/** @type {any} */ x, /** @type {number} */ i) => {
    if (!isObject(x) || !isText(x.view) || !isText(x.tier)) {
      bad.push(`results[${i}] has no view or tier`);
      return;
    }
    const at = `${x.tier} ${x.view}`;
    if (seen.has(at)) bad.push(`${at} is listed twice`);
    seen.add(at);
    if (!isPositive(x.width) || !isPositive(x.height)) bad.push(`${at}: no render resolution`);
    if (!['fps', 'medianMs', 'p99Ms', 'gpuMs', 'cpuMs'].every((k) => isMs(x[k]))) bad.push(`${at}: a time is not a number or null`);
    if (!isObject(x.passes) || !Object.values(x.passes).every((ms) => ms !== null && isMs(ms))) bad.push(`${at}: passes are not numbers`);
  });
  return bad;
}

/**
 * Baseline key of an adapter: vendor and architecture, all a report carries.
 * @param {{ vendor?: string, architecture?: string } | null | undefined} a
 */
export const adapterKey = (a) => [a?.vendor, a?.architecture].filter(Boolean).join(' ');

/** Floors to commit: 80 % of what was measured, rounded down, never above 60. */
export function proposeFloors(/** @type {Record<string, { fps: number | null }>} */ views) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const [view, s] of Object.entries(views)) if (s.fps != null) out[view] = Math.min(60, Math.floor(s.fps * 0.8));
  if (out.overview != null) out.overview = Math.max(45, out.overview);
  return out;
}

/**
 * Per-view FPS floors for the baseline from a report, with where they came from.
 * Throws when the report cannot state any for a real GPU.
 * @param {any} report
 */
export function floorsFromReport(report) {
  const bad = benchmarkProblems(report);
  if (bad.length) throw new Error(`unusable benchmark: ${bad.join('; ')}`);
  const r = /** @type {BenchmarkReport} */ (report);
  if (r.renderer !== 'webgpu') throw new Error('floors come from a WebGPU benchmark; this one ran on webgl2');
  if (!r.adapter || r.adapter.software) throw new Error('floors need a real GPU; this benchmark ran on a software adapter');
  const adapter = adapterKey(r.adapter);
  if (!adapter) throw new Error('the browser did not name the adapter, so its floors would have no key');
  const rows = r.results.filter((x) => x.tier === FLOOR_TIER);
  if (!rows.length) throw new Error(`floors are stated for the "${FLOOR_TIER}" tier, which this benchmark did not run`);
  const floors = proposeFloors(Object.fromEntries(rows.map((x) => [x.view, x])));
  return {
    adapter, floors,
    source: { build: r.build.sha, when: r.when, tier: FLOOR_TIER, width: rows[0].width, height: rows[0].height }
  };
}
