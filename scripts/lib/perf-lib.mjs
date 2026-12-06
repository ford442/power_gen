/**
 * perf-lib.mjs — the parts of `npm run test:perf` that are arithmetic or run inside the page, kept
 * out of scripts/perf.mjs so scripts/tests/perf.test.mjs can test them without a browser (#281).
 *
 *   probes         one init script: an animation-frame recorder + live GPU-object counters
 *   statistics     percentile / frame stats / median
 *   transfer       what a response costs on the wire, the same on any server (gzip-equivalent)
 *   verdicts       gates: transfer + first frame vs the baseline, memory cycles, soak
 *
 * docs/PERFORMANCE.md is the contract these implement.
 */
import { createHash } from 'node:crypto';
import { cpus, platform } from 'node:os';
import { gzipSync } from 'node:zlib';

// ───────────────────────────── statistics ─────────────────────────────

/** @param {number[]} xs @param {number} p 0…100, linear interpolation (the "type 7" quantile) */
export function percentile(xs, p) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const h = ((s.length - 1) * p) / 100;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return s[lo] + (s[hi] - s[lo]) * (h - lo);
}

export const median = (/** @type {number[]} */ xs) => percentile(xs, 50);

const round = (/** @type {number} */ x, d = 1) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

/**
 * Frame statistics from animation-frame timestamps (ms, DOMHighResTimeStamp).
 * `fps` is frames over wall time, which is what a person sees; `p95Ms` / `p99Ms` are the frame
 * times the slowest 5 % / 1 % of frames took; `longFrames` is how many exceeded 50 ms.
 * @param {number[]} stamps
 */
export function frameStats(stamps) {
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

// ───────────────────────────── transfer ─────────────────────────────

const COMPRESSIBLE = /javascript|ecmascript|json|html|css|svg|wasm|xml|text\//i;

/**
 * Bytes a response costs on the wire, **independent of the server**: a text-like body counts as
 * its gzip size (what any host that compresses sends, and what `vite preview` — which does not —
 * would), anything else as the bytes that crossed the wire; a response with no body on the wire
 * (HTTP cache, 304) costs its headers only. So a local `vite preview` and the deployed site give
 * comparable numbers, and a baseline does not move when someone turns on brotli.
 * @param {{ contentType?: string, status: number, body: Buffer | null, wireBody: number, wireHeaders: number }} r
 */
export function wireBytes({ contentType = '', status, body, wireBody, wireHeaders }) {
  if (status === 304 || wireBody <= 0 || !body) return Math.max(0, wireHeaders) + Math.max(0, wireBody);
  const payload = COMPRESSIBLE.test(contentType) ? gzipSync(body).length : wireBody;
  return Math.max(0, wireHeaders) + payload;
}

/**
 * Resources fetched in full more than once: one URL answered 200 with a body twice (or more) in
 * the window. A revalidation (304) or a cache hit is not a second download; that is the point of
 * the service worker's default-cache-mode fetches (docs/CLASSROOM.md).
 * @param {{ url: string, status: number, wireBody: number }[]} responses
 */
export function duplicateDownloads(responses) {
  /** @type {Map<string, number>} */
  const full = new Map();
  for (const r of responses) if (r.status === 200 && r.wireBody > 0) full.set(r.url, (full.get(r.url) ?? 0) + 1);
  return [...full].filter(([, n]) => n > 1).map(([url, n]) => ({ url, n }));
}

// ───────────────────────────── identity ─────────────────────────────

/**
 * Which machine a first-frame time was measured on: CPU model × count × platform, hashed. A time
 * is only comparable with one from the same kind of machine, so the baseline is keyed by this.
 */
export function machineId() {
  const c = cpus();
  return createHash('sha256').update(`${platform()}|${c[0]?.model ?? '?'}|${c.length}`).digest('hex').slice(0, 10);
}

/** `local` for a server on this machine, `deployed` otherwise (they differ in compression, latency, caching). */
export function defaultProfile(/** @type {string} */ url) {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' ? 'local' : 'deployed';
  } catch { return 'deployed'; }
}

// ───────────────────────────── verdicts ─────────────────────────────

/** @typedef {{ ok: boolean, problems: string[], notes: string[] }} Verdict */

/** @returns {Verdict} */
const verdict = () => ({ ok: true, problems: [], notes: [] });

/**
 * Compare a load measurement with the baseline for this profile.
 *
 * Transfer is a hard gate: it is deterministic (gzip-equivalent bytes of the same files), so
 * baseline + tolerance is meaningful on any machine. First-frame time depends on the machine; it
 * is gated only against a baseline recorded on the same `machineId`, and otherwise reported with
 * the instruction to seed one (an honest "not gated yet", never a silent pass).
 *
 * @param {{ renderer: string, scenario: Record<string, { transferKB: number, ttffMs: number }>, machine: string }} m
 * @param {any} baseline the file's `profiles[profile]` (or undefined)
 * @param {number} tolerance 0.10 = baseline + 10 %
 * @param {{ transferSlackKB?: number }} [opts]
 * @returns {Verdict}
 */
export function loadVerdict(m, baseline, tolerance = 0.1, opts = {}) {
  const v = verdict();
  const slack = opts.transferSlackKB ?? 1;
  const bt = baseline?.transfer?.[m.renderer];
  const bf = baseline?.ttff?.[m.machine]?.[m.renderer];
  if (!bt) {
    v.ok = false;
    v.problems.push(`no transfer baseline for ${m.renderer} — run with --write-baseline and commit config/perf-baseline.json`);
  }
  for (const [name, got] of Object.entries(m.scenario)) {
    if (bt?.[name] != null) {
      const limit = bt[name] * (1 + tolerance) + slack;
      if (got.transferKB > limit) {
        v.ok = false;
        v.problems.push(`${m.renderer} ${name} transfer ${got.transferKB.toFixed(1)} kB > baseline ${bt[name]} kB + ${Math.round(tolerance * 100)} % (${limit.toFixed(1)} kB)`);
      }
    } else if (bt) {
      v.problems.push(`no transfer baseline for ${m.renderer} ${name}`);
      v.ok = false;
    }
    if (bf?.[name] != null) {
      const limit = bf[name] * (1 + tolerance);
      if (got.ttffMs > limit) {
        v.ok = false;
        v.problems.push(`${m.renderer} ${name} first frame ${Math.round(got.ttffMs)} ms > baseline ${bf[name]} ms + ${Math.round(tolerance * 100)} % (${Math.round(limit)} ms) on machine ${m.machine}`);
      }
    }
  }
  if (!bf) v.notes.push(`first-frame time not gated: no baseline for machine ${m.machine} — seed it with --write-baseline on this machine class`);
  return v;
}

/**
 * Heap growth between cycles, and live GPU objects, after 5 cycles through every view (#281).
 *
 * `cycles[i]` was taken after a forced GC at the end of cycle i+1, with the camera back on the
 * overview. Cycle 1 is allowed to be bigger (lazy chunks, pipelines, caches fill once); what must
 * hold is cycle 5 against cycle 2 — heap grows < `heapTolerance`, and the live GPU buffer /
 * texture counts are the same number.
 *
 * @param {{ heapBytes: number, gpu: { buffers: number|null, textures: number|null } | null }[]} cycles
 * @param {{ heapTolerance?: number, from?: number }} [opts] `from`: 1-based cycle to compare against (default 2)
 * @returns {Verdict & { growth: number | null }}
 */
export function memoryVerdict(cycles, opts = {}) {
  const tol = opts.heapTolerance ?? 0.1;
  const from = opts.from ?? 2;
  const v = { ...verdict(), growth: /** @type {number | null} */ (null) };
  if (cycles.length < from + 1) {
    v.ok = false;
    v.problems.push(`need at least ${from + 1} cycles, got ${cycles.length}`);
    return v;
  }
  const a = cycles[from - 1];
  const b = cycles[cycles.length - 1];
  v.growth = (b.heapBytes - a.heapBytes) / a.heapBytes;
  if (v.growth >= tol) {
    v.ok = false;
    v.problems.push(`heap after GC grew ${(v.growth * 100).toFixed(1)} % from cycle ${from} to cycle ${cycles.length} (limit ${tol * 100} %): ${(a.heapBytes / 1e6).toFixed(1)} → ${(b.heapBytes / 1e6).toFixed(1)} MB`);
  }
  if (!a.gpu || !b.gpu) {
    v.notes.push('no GPU object counts (the page created no device / context the probe could see)');
  } else {
    for (const k of /** @type {const} */ (['buffers', 'textures'])) {
      if (a.gpu[k] == null || b.gpu[k] == null) continue;
      if (a.gpu[k] !== b.gpu[k]) {
        v.ok = false;
        v.problems.push(`live GPU ${k}: ${a.gpu[k]} after cycle ${from}, ${b.gpu[k]} after cycle ${cycles.length}`);
      }
    }
  }
  return v;
}

/**
 * A soak: no errors, and a heap that is flat once the app has warmed up.
 * `samples[i].heapBytes` was taken after a forced GC. The first `warmup` fraction is ignored;
 * the rest is compared quarter-mean to quarter-mean, so one noisy sample cannot decide it.
 * @param {{ t: number, heapBytes: number }[]} samples
 * @param {string[]} errors everything that must not have happened
 * @param {{ warmup?: number, tolerance?: number }} [opts]
 * @returns {Verdict & { growth: number | null }}
 */
export function soakVerdict(samples, errors, opts = {}) {
  const v = { ...verdict(), growth: /** @type {number | null} */ (null) };
  if (errors.length) {
    v.ok = false;
    v.problems.push(`${errors.length} error(s) during the soak, first: ${errors[0]}`);
  }
  const tol = opts.tolerance ?? 0.1;
  const body = samples.slice(Math.floor(samples.length * (opts.warmup ?? 0.2)));
  if (body.length < 4) {
    v.notes.push(`only ${body.length} post-warm-up heap samples: flatness not judged (soak too short)`);
    return v;
  }
  const q = Math.max(1, Math.floor(body.length / 4));
  const mean = (/** @type {typeof samples} */ xs) => xs.reduce((s, x) => s + x.heapBytes, 0) / xs.length;
  const first = mean(body.slice(0, q));
  const last = mean(body.slice(-q));
  v.growth = (last - first) / first;
  if (v.growth >= tol) {
    v.ok = false;
    v.problems.push(`heap not flat: ${(first / 1e6).toFixed(1)} → ${(last / 1e6).toFixed(1)} MB (+${(v.growth * 100).toFixed(1)} %, limit ${tol * 100} %) over ${body.length} samples`);
  }
  return v;
}

/**
 * Frame-rate floors. The overview must hold 45 FPS on a real GPU (the owner's pass); the other
 * views are held to the floor stated in the baseline for that adapter, if one is.
 * @param {Record<string, { fps: number | null }>} views
 * @param {Record<string, number> | undefined} floors per-view, from the baseline's `floors[adapter]`
 * @param {{ overviewFloor?: number }} [opts]
 * @returns {Verdict}
 */
export function fpsVerdict(views, floors, opts = {}) {
  const v = verdict();
  const overview = opts.overviewFloor ?? 45;
  const want = { overview, ...(floors ?? {}) };
  if (floors?.overview != null) want.overview = Math.max(overview, floors.overview);
  for (const [view, floor] of Object.entries(want)) {
    const got = views[view]?.fps;
    if (got == null) {
      v.ok = false;
      v.problems.push(`${view}: no frame rate measured`);
    } else if (got < floor) {
      v.ok = false;
      v.problems.push(`${view}: ${got} FPS < floor ${floor}`);
    }
  }
  if (!floors) v.notes.push('no per-bench floors stated for this adapter — run --write-floors to propose them');
  return v;
}

/** Floors to commit: 80 % of what was measured, rounded down, never above 60. */
export function proposeFloors(/** @type {Record<string, { fps: number | null }>} */ views) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const [view, s] of Object.entries(views)) if (s.fps != null) out[view] = Math.min(60, Math.floor(s.fps * 0.8));
  if (out.overview != null) out.overview = Math.max(45, out.overview);
  return out;
}

// ───────────────────────────── in the page ─────────────────────────────

/**
 * Init script (runs in every document before the app). Two instruments, nothing else:
 *
 *   window.__perf.stamps    animation-frame timestamps since the last `mark()` (capped)
 *   window.__perf.firstFrame  performance.now() of the second animation frame after the renderer
 *                           came up — the first one painted by the app, which is "time to first frame"
 *   window.__perf.gpu()     live GPU objects: { buffers, textures, … } or null
 *
 * "Live" = created and neither destroyed nor garbage-collected, so an app that drops a buffer
 * without `destroy()` and lets the GC take it is not a leak, and one that keeps it is.
 * Plain function: Playwright serialises it, so it may close over nothing.
 */
export function pagePerfProbes() {
  /** @type {any} */
  const w = window;
  const perf = { stamps: /** @type {number[]} */ ([]), frames: 0, firstFrame: /** @type {number|null} */ (null), up: 0 };
  w.__perf = perf;
  const raf = w.requestAnimationFrame.bind(w);
  w.requestAnimationFrame = (/** @type {FrameRequestCallback} */ cb) => raf((t) => {
    perf.frames++;
    if (perf.stamps.length < 20000) perf.stamps.push(t);
    if (perf.firstFrame == null && w.currentRenderer && w.multiVisualizer) {
      perf.up++;
      if (perf.up === 2) perf.firstFrame = performance.now();
    }
    cb(t);
  });
  perf.mark = () => { perf.stamps.length = 0; };

  /** @type {Record<string, number>} */
  const live = {};
  /** @type {Set<string>} */
  const kinds = new Set();
  const registry = typeof FinalizationRegistry === 'function'
    ? new FinalizationRegistry((/** @type {string} */ kind) => { live[kind]--; })
    : null;
  const gone = new WeakSet();
  /** Count `create` on `proto` as `kind`; each `ends` method (`deleteBuffer(obj)`) takes one away. */
  const track = (/** @type {any} */ proto, /** @type {string} */ create, /** @type {string} */ kind, /** @type {string[]} */ ends) => {
    if (!proto || typeof proto[create] !== 'function') return;
    kinds.add(kind);
    live[kind] ??= 0;
    const make = proto[create];
    proto[create] = function (...args) {
      const obj = make.apply(this, args);
      if (obj && typeof obj === 'object') { live[kind]++; registry?.register(obj, kind, obj); }
      return obj;
    };
    for (const end of ends) {
      const f = proto[end];
      if (typeof f !== 'function') continue;
      proto[end] = function (...args) {
        const target = args[0];
        if (target && typeof target === 'object' && !gone.has(target)) { gone.add(target); live[kind]--; registry?.unregister(target); }
        return f.apply(this, args);
      };
    }
  };
  if (typeof GPUDevice !== 'undefined') {
    // WebGPU ends an object with its own `destroy()`, so that hook lives on the object's prototype.
    const wrapEnd = (/** @type {any} */ Cls, /** @type {string} */ kind) => {
      if (!Cls) return;
      const destroy = Cls.prototype.destroy;
      Cls.prototype.destroy = function () {
        if (!gone.has(this)) { gone.add(this); live[kind]--; registry?.unregister(this); }
        return destroy.call(this);
      };
    };
    track(GPUDevice.prototype, 'createBuffer', 'buffers', []);
    track(GPUDevice.prototype, 'createTexture', 'textures', []);
    wrapEnd(typeof GPUBuffer !== 'undefined' ? GPUBuffer : null, 'buffers');
    wrapEnd(typeof GPUTexture !== 'undefined' ? GPUTexture : null, 'textures');
  }
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const P = WebGL2RenderingContext.prototype;
    track(P, 'createBuffer', 'buffers', ['deleteBuffer']);
    track(P, 'createTexture', 'textures', ['deleteTexture']);
    track(P, 'createFramebuffer', 'framebuffers', ['deleteFramebuffer']);
    track(P, 'createRenderbuffer', 'renderbuffers', ['deleteRenderbuffer']);
    track(P, 'createVertexArray', 'vertexArrays', ['deleteVertexArray']);
    track(P, 'createProgram', 'programs', ['deleteProgram']);
  }
  perf.gpu = () => (kinds.size ? { ...live } : null);
}

/** Playwright wants a string for an init script that takes no argument. */
export const PROBES_SOURCE = `(${pagePerfProbes.toString()})()`;
