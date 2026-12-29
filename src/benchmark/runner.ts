/**
 * The benchmark run (docs/PERFORMANCE.md → Run benchmark): visits each view at
 * each fixed quality tier and measures its frames. Behind the Graphics panel's
 * button, `window.runBenchmark()` and `npm run test:perf --mode views`, so all
 * three measure the same thing.
 *
 * Every view starts from the same state on every machine — boot plants, SEG
 * spinning up, seeded particles, the bench's own camera — and each drawn frame
 * advances the session clock by one fixed step. Only the frame timing is wall
 * time. The user's lab is put back afterwards, also when the run is cancelled.
 */
import { buildInfo } from '../build-info';
import type { CameraState } from '../camera-controller';
import type { QualityPreset } from '../performance-profiler-types';
import type { LabSession } from '../session/lab-session';
import { captureLabSnapshot, restoreLabSnapshot } from '../session/lab-snapshot';
import { CLOCK_STEP_S } from '../session/session-clock';
import { SEGOperatorState, segOperator } from '../seg-operator-state';
import { clearSimulationSeed, getSimulationSeed, setSimulationSeed } from '../telemetry/deterministic-rng';
import { telemetryHub } from '../telemetry-hub';
import {
  BENCHMARK_FORMAT, BENCHMARK_TIERS, BENCHMARK_VERSION, frameStats, medianMs, passMedians, recommendTier,
  type BenchmarkReport, type BenchmarkResult
} from './benchmark-report.js';

export interface BenchmarkProgress {
  done: number;
  total: number;
  tier: string;
  view: string;
  /** The view just measured; absent when it is about to start. */
  result?: BenchmarkResult;
}

export interface BenchmarkOptions {
  /** `overview` and device ids; default: all of them. */
  views?: string[];
  /** `low` / `high` / `ultra` (WebGPU); default: all three. WebGL2 has none and ignores this. */
  tiers?: string[];
  /** Frame sampling per view, s. */
  seconds?: number;
  /** Least time between entering a view and measuring it, s. */
  settleSeconds?: number;
  signal?: AbortSignal;
  onProgress?: (p: BenchmarkProgress) => void;
}

/** What the runner uses of either renderer; `profiler` is WebGPU's. */
interface BenchHost {
  session: LabSession;
  canvas: HTMLCanvasElement;
  time: number;
  devices: Record<string, unknown>;
  applyGraphicsSettings?(): void;
  fluidPreset?: 'high' | 'off' | null;
  profiler?: {
    device: GPUDevice;
    adapterInfo: { vendor?: string; architecture?: string; software?: boolean; fallback?: boolean } | null;
    setQualityPreset(preset: QualityPreset): void;
    postTierFloor: string | null;
    timingEnabled: boolean;
    gpuPassTimesMs: Record<string, number>;
    lastGpuTimeMs: number;
    frameCpuMs: number;
  } | null;
}

export const BENCHMARK_SEED = 1;
export const DEFAULT_SECONDS = 2;
export const DEFAULT_SETTLE_S = 1;
/** Too few frames say nothing: a slow view is sampled for longer, up to a limit. */
const MIN_INTERVALS = 10;
const MAX_SAMPLE_MS = 15_000;
const MAX_SETTLE_MS = 20_000;
/** No chunk or model has arrived for this long: the view has what it draws. */
const QUIET_MS = 500;

let running = false;

function blockedReason(host: BenchHost): string | null {
  const { session } = host;
  if (running) return 'A benchmark is already running.';
  if (document.hidden) return 'The page has to be visible.';
  if (session.hardwareBridge.isConnected) return 'Disconnect the hardware twin first: the benchmark would drive it.';
  if (session.experimentClock) return 'Stop the running experiment or challenge first.';
  if (session.circuit) return 'Close the Circuit Lab first.';
  if (telemetryHub.isReplayMode()) return 'Leave the telemetry replay first.';
  if (telemetryHub.isRecording()) return 'Stop the telemetry recording first.';
  return null;
}

function snapCamera(cam: CameraState): void {
  if (!cam.transitionActive || !cam.endPos || !cam.endTarget) return;
  for (let i = 0; i < 3; i++) {
    cam.position[i] = cam.endPos[i];
    cam.target[i] = cam.endTarget[i];
  }
  cam.transitionActive = false;
}

/** The state every view is measured from. */
function resetScene(host: BenchHost): void {
  const { session } = host;
  setSimulationSeed(BENCHMARK_SEED, false);
  for (const [id, device] of Object.entries(session.devices)) {
    if (!session.mobility?.owns(id)) device.resetForModeEntry?.();
  }
  const fresh = new SEGOperatorState();
  segOperator.targetDrive = fresh.targetDrive;
  segOperator.magneticFieldStrength = fresh.magneticFieldStrength;
  segOperator.loadResistance = fresh.loadResistance;
  segOperator.reset();
  segOperator.physics.segPhase = 0;
  segOperator.physics.segSlipPhase.fill(0);
  segOperator.start();
  session.plantWorker?.cancel();
  session.simRateController.accumulator = 0;
  host.time = 0;
}

/** Hold the user's lab, take over its clock and quality, and return how to give both back. */
async function takeOver(host: BenchHost): Promise<() => Promise<void>> {
  const { session, profiler } = host;
  const snapshot = await captureLabSnapshot();
  const seed = getSimulationSeed();
  const { clock, timeline, devicesEnabled } = session;
  const { position, target } = session.camera.camera;
  const camera = { position: [...position], target: [...target] };
  const { time, fluidPreset } = host;
  const paused = clock.paused;
  const slider = document.getElementById('speedControl') as HTMLInputElement | null;
  const speed = slider?.value;
  const postTierFloor = profiler?.postTierFloor ?? null;
  const timing = profiler?.timingEnabled ?? false;

  // The rewind history stays the user's: benchmark frames are not logged.
  session.timeline = null;
  session.devicesEnabled = Object.fromEntries(Object.keys(devicesEnabled).map((id) => [id, true]));
  if (slider) slider.value = '50'; // 1×
  if (host.fluidPreset !== undefined) host.fluidPreset = null;
  if (profiler) {
    profiler.postTierFloor = null;
    profiler.timingEnabled = profiler.device.features.has('timestamp-query');
  }
  clock.setPaused(false);
  clock.setFixedStep(CLOCK_STEP_S);

  return async () => {
    clock.setFixedStep(null);
    clock.setPaused(paused);
    session.devicesEnabled = devicesEnabled;
    if (host.fluidPreset !== undefined) host.fluidPreset = fluidPreset;
    if (profiler) {
      profiler.postTierFloor = postTierFloor;
      profiler.timingEnabled = timing;
      host.applyGraphicsSettings?.();
    }
    try {
      if (!(await restoreLabSnapshot(snapshot))) console.warn('[benchmark] the lab state was restored only in part');
    } finally {
      if (seed === null) clearSimulationSeed();
      if (slider && speed !== undefined) slider.value = speed;
      host.time = time;
      const cam = session.camera.camera;
      snapCamera(cam);
      for (let i = 0; i < 3; i++) {
        cam.position[i] = camera.position[i];
        cam.target[i] = camera.target[i];
      }
      session.timeline = timeline;
    }
  };
}

/** Animation frames that stop with a reason: cancelled, tab hidden, or the clock paused. */
class Frames {
  private readonly stop = new AbortController();
  /** When the last script, model or other file arrived. */
  private lastFetch = 0;
  private readonly fetches: PerformanceObserver | null;
  private readonly off: () => void;

  constructor(session: LabSession, signal: AbortSignal | undefined) {
    const cancel = (): void => this.stop.abort(signal?.reason);
    const hidden = (): void => {
      if (document.hidden) this.stop.abort(new Error('The page was hidden, so the browser stopped drawing it. Run the benchmark again and keep it in view.'));
    };
    if (signal?.aborted) cancel();
    signal?.addEventListener('abort', cancel);
    document.addEventListener('visibilitychange', hidden);
    const offClock = session.clock.subscribe(() => {
      if (session.clock.paused) this.stop.abort(new Error('The lab was paused during the benchmark.'));
    });
    this.fetches = typeof PerformanceObserver === 'function'
      ? new PerformanceObserver(() => { this.lastFetch = performance.now(); })
      : null;
    this.fetches?.observe({ type: 'resource' });
    this.off = () => {
      signal?.removeEventListener('abort', cancel);
      document.removeEventListener('visibilitychange', hidden);
      offClock();
    };
  }

  dispose(): void {
    this.off();
    this.fetches?.disconnect();
  }

  next(): Promise<number> {
    const { signal } = this.stop;
    return new Promise((resolve, reject) => {
      const fail = (): void => {
        cancelAnimationFrame(id);
        reject(signal.reason as Error);
      };
      const id = requestAnimationFrame((t) => {
        signal.removeEventListener('abort', fail);
        resolve(t);
      });
      if (signal.aborted) fail();
      else signal.addEventListener('abort', fail, { once: true });
    });
  }

  /** Until the view has its code, models and pipelines, and at least `ms`. */
  async settle(ms: number): Promise<void> {
    const t0 = performance.now();
    for (let n = 1; ; n++) {
      await this.next();
      const now = performance.now();
      if (now - t0 > MAX_SETTLE_MS) return;
      const compiling = Object.values(window.getRendererInfo?.().pipelineTiers?.states ?? {}).includes('compiling');
      if (n >= 3 && now - t0 >= ms && now - this.lastFetch >= QUIET_MS && !compiling) return;
    }
  }
}

async function measure(host: BenchHost, frames: Frames, tier: string, view: string, seconds: number): Promise<BenchmarkResult> {
  const { profiler, canvas } = host;
  const stamps = [await frames.next()];
  const drawn = window.getRendererInfo?.().frames;
  const cpu: number[] = [];
  const gpu: number[] = [];
  const passes: Record<string, number>[] = [];
  // A resolved frame replaces the map, so a new object is a new sample.
  let seen = profiler?.gpuPassTimesMs;
  for (;;) {
    stamps.push(await frames.next());
    if (profiler) {
      cpu.push(profiler.frameCpuMs);
      if (profiler.timingEnabled && profiler.gpuPassTimesMs !== seen) {
        seen = profiler.gpuPassTimesMs;
        gpu.push(profiler.lastGpuTimeMs);
        passes.push(seen);
      }
    }
    const ms = stamps[stamps.length - 1] - stamps[0];
    if (ms >= seconds * 1000 && (stamps.length > MIN_INTERVALS || ms >= MAX_SAMPLE_MS)) break;
  }
  // Animation frames go on while a lost device recovers; those are not the renderer's.
  const after = window.getRendererInfo?.().frames;
  if (drawn !== undefined && after !== undefined && after - drawn < (stamps.length - 1) / 2) {
    throw new Error(`The renderer stopped drawing in ${view} (${tier}).`);
  }
  return {
    tier, view, ...frameStats(stamps),
    width: canvas.width, height: canvas.height,
    cpuMs: medianMs(cpu), gpuMs: medianMs(gpu), gpuSamples: gpu.length, passes: passMedians(passes)
  };
}

function pick(asked: string[] | undefined, known: readonly string[], what: string): string[] {
  const unknown = asked?.filter((x) => !known.includes(x)) ?? [];
  if (unknown.length) throw new Error(`Unknown benchmark ${what}: ${unknown.join(', ')} (${known.join(', ')})`);
  return asked?.length ? [...new Set(asked)] : [...known];
}

export function benchmarkViews(): string[] {
  return ['overview', ...Object.keys(window.multiVisualizer?.devices ?? {})];
}

export async function runBenchmark(options: BenchmarkOptions = {}): Promise<BenchmarkReport> {
  const host = window.multiVisualizer as unknown as BenchHost | undefined;
  if (!host?.session || !window.setMode) throw new Error('The 3D view is not running.');
  const blocked = blockedReason(host);
  if (blocked) throw new Error(blocked);
  const { session, profiler } = host;
  const views = pick(options.views, benchmarkViews(), 'views');
  const tiers = profiler ? pick(options.tiers, BENCHMARK_TIERS, 'tiers') : ['default'];
  const { seconds = DEFAULT_SECONDS, settleSeconds = DEFAULT_SETTLE_S, onProgress } = options;
  if (!(seconds > 0) || !(settleSeconds >= 0)) throw new Error('Benchmark times must be positive.');

  running = true;
  const results: BenchmarkResult[] = [];
  const total = tiers.length * views.length;
  let gpuTiming = false;
  try {
    const giveBack = await takeOver(host);
    const frames = new Frames(session, options.signal);
    try {
      gpuTiming = profiler?.timingEnabled ?? false;
      for (const tier of tiers) {
        profiler?.setQualityPreset(tier as QualityPreset);
        for (const view of views) {
          onProgress?.({ done: results.length, total, tier, view });
          window.setMode(view);
          snapCamera(session.camera.camera);
          resetScene(host);
          await frames.settle(settleSeconds * 1000);
          const result = await measure(host, frames, tier, view, seconds);
          results.push(result);
          onProgress?.({ done: results.length, total, tier, view, result });
        }
      }
    } finally {
      frames.dispose();
      await giveBack();
    }
  } finally {
    running = false;
  }

  const { sha, builtAt } = buildInfo();
  const info = profiler?.adapterInfo;
  return {
    format: BENCHMARK_FORMAT,
    version: BENCHMARK_VERSION,
    when: new Date().toISOString(),
    build: { sha, builtAt },
    renderer: profiler ? 'webgpu' : 'webgl2',
    adapter: info
      ? { vendor: info.vendor ?? '', architecture: info.architecture ?? '', software: !!(info.software || info.fallback) }
      : null,
    canvas: { cssWidth: host.canvas.clientWidth, cssHeight: host.canvas.clientHeight, dpr: window.devicePixelRatio || 1 },
    run: { seed: BENCHMARK_SEED, stepS: CLOCK_STEP_S, seconds, settleSeconds, gpuTiming },
    results,
    recommended: recommendTier(results)
  };
}
