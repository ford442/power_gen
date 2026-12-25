/**
 * Auto-quality controller: decides how much of the frame to give up, and when.
 * Pure state machine (no DOM, no GPU) — `PerformanceProfiler` feeds it one
 * frame interval at a time and copies `level` / `tier` / `scale` out.
 *
 * A slow `requestAnimationFrame` does not mean a slow GPU. Energy Saver, iOS
 * Low Power Mode and 30 Hz projectors hold an idle GPU at a steady 33 ms, which
 * looks exactly like a GPU that needs 30 ms. So:
 *
 *   GPU timestamps  Late frames count as load only if the GPU time fills the
 *                   frame budget. Late with an idle GPU is a capped display.
 *   no timestamps   Late frames start a **probe**: about a second at the lowest
 *                   resolution and particle count, with the effects tier held.
 *                   Faster → the load is real, shed it for good. Not faster →
 *                   put everything back and take the interval as the display's.
 *
 * What is shed goes resolution first (1 → 0.6), then the effects tier. Every
 * change is followed by a settle time, and an upward step that did not hold
 * doubles the wait before the next, so targets are not reallocated in a loop.
 * docs/PERFORMANCE.md → Auto-quality.
 */

export type AutoTier = 'high' | 'medium' | 'low' | 'critical';

/** Resolution steps, as a fraction of device pixels. */
export const RENDER_SCALE_STEPS: readonly number[] = [1, 0.85, 0.7, 0.6];
const TIERS: readonly AutoTier[] = ['high', 'medium', 'low', 'critical'];
/** `qualityLevel` (particles, mesh LOD) per tier. */
export const TIER_LEVELS: Readonly<Record<AutoTier, number>> = { high: 1, medium: 0.7, low: 0.5, critical: 0.3 };

/** 60 fps is enough on any display: a 120 Hz panel does not lose effects to chase 120. */
const TARGET_MS = 1000 / 60;
/** Late above budget × this (45 fps at 60 Hz); on time below × ON_TIME (55 fps). Between: hold. */
const LATE = 4 / 3;
const ON_TIME = 1.1;
/** A probe or trial counts as faster / slower past this ratio. */
const FASTER = 0.9;
const SLOWER = 1.1;
/** GPU share of the budget at which late frames are its fault, and that an upward step may fill. */
const GPU_BUSY = 0.8;
/** Slower than 24 fps is rarely a display cap: such a probe may also drop the effects tier. */
const LIKELY_CAP_MS = 1000 / 24;
/** Slower than 10 fps is never one. */
const MAX_CAP_MS = 100;
/** A window is judged after this much time and this many frames. */
const WINDOW_MS = 750;
const WINDOW_FRAMES = 8;
const BOOT_SETTLE_MS = 1500;
const SETTLE_MS = 350;
/** Windows on time before an upward step; doubles each time one fails. */
const RAISE_WINDOWS = 4;
const RAISE_WINDOWS_MAX = 128;
/** Late within this many windows of an upward step: that step is to blame. */
const RAISE_TRIAL = 4;
/** Late windows with nothing left to shed before trying a step up. */
const STUCK_WINDOWS = 12;
/** Particle level during a probe: low enough to matter, above every on / off gate. */
const PROBE_LEVEL = 0.35;

type Step = 'scale' | 'tier';

export class AutoQuality {
  /** Measured display cap (ms), once a probe or GPU timing has shown one; 0 = none. */
  capMs = 0;
  /** Shortest sustained frame interval seen — the refresh estimate. 0 until the first window. */
  refreshMs = 0;
  /** Why the controller is where it is (debug panel, getRendererInfo). */
  reason = 'warm-up';

  private scaleIdx = 0;
  private tierIdx = 0;
  private dynamicScale = true;

  private samples: number[] = [];
  private gpuSamples: number[] = [];
  private elapsed = 0;
  private settleLeft = BOOT_SETTLE_MS;

  /** 0 = none, 1 = pixels + particles, 2 = everything. */
  private probe: 0 | 1 | 2 = 0;
  private beforeMs = 0;
  /** A probe showed the load is real; `goalMs` is the best it reached. */
  private proven = false;
  private goalMs = 0;
  /** Load was proven at least once in this view. */
  private everProven = false;
  /** Fewer pixels helped (false: shed the effects tier first). */
  private pixelsHelp = true;

  private late = 0;
  private onTime = 0;
  private raiseAfter = RAISE_WINDOWS;
  private raised: Step | null = null;
  private sinceRaise = 0;
  /** `raised` came from {@link tryUnstick}: judge it by interval, not lateness. */
  private unsticking = false;
  private stuckAfter = STUCK_WINDOWS;

  get tier(): AutoTier {
    return this.probe === 2 ? 'critical' : TIERS[this.tierIdx];
  }

  get level(): number {
    return this.probe === 1 ? Math.min(PROBE_LEVEL, TIER_LEVELS[this.tier]) : TIER_LEVELS[this.tier];
  }

  get scale(): number {
    if (!this.dynamicScale) return 1;
    return RENDER_SCALE_STEPS[this.probe ? RENDER_SCALE_STEPS.length - 1 : this.scaleIdx];
  }

  get probing(): boolean {
    return this.probe !== 0;
  }

  /** The frame time the controller aims for. */
  get budgetMs(): number {
    return Math.max(TARGET_MS, this.capMs);
  }

  /** Start over at `tier`. `dynamicScale: false` keeps the resolution fixed (a hand-set `renderScale`). */
  reset(opts: { tier?: AutoTier; dynamicScale?: boolean } = {}): void {
    this.tierIdx = Math.max(0, TIERS.indexOf(opts.tier ?? 'high'));
    this.scaleIdx = 0;
    this.dynamicScale = opts.dynamicScale ?? this.dynamicScale;
    this.capMs = this.refreshMs = 0;
    this.newLoad();
    this.settle(BOOT_SETTLE_MS);
    this.reason = 'warm-up';
  }

  /** Another view: what was learned about the load no longer holds (the display cap does). */
  newLoad(): void {
    this.settle();
    this.proven = this.everProven = this.unsticking = false;
    this.pixelsHelp = true;
    this.goalMs = 0;
    this.raised = null;
    this.raiseAfter = RAISE_WINDOWS;
    this.stuckAfter = STUCK_WINDOWS;
  }

  /** The next frames are not representative (pipelines compiling, targets reallocated): skip them. */
  settle(ms = SETTLE_MS): void {
    this.probe = 0;
    this.late = this.onTime = 0;
    this.skip(ms);
  }

  /** One frame. `gpuMs` is 0 when there is no timing. */
  frame(frameMs: number, gpuMs = 0): void {
    if (!(frameMs > 0)) return;
    if (this.settleLeft > 0) {
      this.settleLeft -= frameMs;
      return;
    }
    this.samples.push(frameMs);
    if (gpuMs > 0) this.gpuSamples.push(gpuMs);
    this.elapsed += frameMs;
    if (this.elapsed < WINDOW_MS || this.samples.length < WINDOW_FRAMES) return;

    const sorted = this.samples.sort((a, b) => a - b);
    // Without the slowest tenth: one GC pause or tab switch is not load.
    const kept = sorted.slice(0, sorted.length - Math.ceil(sorted.length / 10));
    const mean = kept.reduce((s, v) => s + v, 0) / kept.length;
    const fast = sorted[Math.floor(sorted.length / 5)];
    const gpu = this.gpuSamples.sort((a, b) => a - b)[this.gpuSamples.length >> 1] ?? 0;
    this.skip(0);
    this.judge(mean, fast, gpu);
  }

  private skip(ms: number): void {
    this.samples = [];
    this.gpuSamples = [];
    this.elapsed = 0;
    this.settleLeft = ms;
  }

  private judge(mean: number, fast: number, gpu: number): void {
    this.refreshMs = this.refreshMs ? Math.min(this.refreshMs, fast) : fast;
    // Faster than the cap allows: it was lifted (charger plugged in, other monitor).
    if (this.capMs && mean < this.capMs * 0.8) this.capMs = 0;

    if (this.probe) return this.endProbe(mean);
    if (this.unsticking) return this.endUnstick(mean);

    const lateAt = this.proven && !gpu
      ? Math.max(this.budgetMs * LATE, this.goalMs * 1.15)
      : this.budgetMs * LATE;
    if (this.raised && ++this.sinceRaise > RAISE_TRIAL) {
      this.raised = null;
      this.raiseAfter = RAISE_WINDOWS;
    }
    if (mean > lateAt) {
      this.onTime = 0;
      this.late++;
      this.onLate(mean, gpu);
    } else if (mean > this.budgetMs * LATE) {
      // As fast as the last probe got, still short of the target: is that a
      // cap, or is there more to shed? Ask again from here.
      this.proven = false;
      this.late = 1;
      this.onTime = 0;
    } else {
      this.late = 0;
      if (mean > this.budgetMs * ON_TIME) {
        this.onTime = 0;
        return;
      }
      if (++this.onTime >= 2) this.proven = false;
      if (this.onTime >= this.raiseAfter) this.raise(gpu);
    }
  }

  private onLate(mean: number, gpu: number): void {
    if (this.raised) {
      this.undoRaise();
      return;
    }
    // Two in a row, so the window a cap starts in is not taken for a slow GPU.
    if (this.late < 2 && !this.proven) return;
    if (gpu > 0) {
      if (gpu > this.budgetMs * GPU_BUSY) this.lower('GPU over budget');
      else if (mean <= MAX_CAP_MS) this.setCap(mean, 'GPU idle, frames late: display cap');
      return;
    }
    if (this.proven || mean > MAX_CAP_MS) {
      if (!this.lower('frames late') && mean <= MAX_CAP_MS && this.late >= this.stuckAfter) this.tryUnstick(mean);
      return;
    }
    // At the bottom there is nothing to take away, so no probe to run.
    if (this.tierIdx === TIERS.length - 1 && (!this.dynamicScale || this.scaleIdx === RENDER_SCALE_STEPS.length - 1)) {
      if (this.late >= this.stuckAfter) this.tryUnstick(mean);
      return;
    }
    this.beforeMs = mean;
    this.startProbe(1);
  }

  private startProbe(stage: 1 | 2): void {
    this.settle();
    this.probe = stage;
    this.reason = 'probing: is the display capped?';
  }

  private endProbe(mean: number): void {
    const stage = this.probe;
    const before = this.beforeMs;
    if (mean < before * FASTER) {
      this.settle();
      this.proven = this.everProven = true;
      this.pixelsHelp = stage === 1;
      this.goalMs = mean;
      this.lower('GPU load confirmed');
    } else if (stage === 1 && (before > LIKELY_CAP_MS || this.everProven)) {
      this.startProbe(2);
    } else {
      this.settle();
      this.setCap(before, 'less work was no faster: display cap');
    }
  }

  private setCap(ms: number, reason: string): void {
    this.capMs = ms;
    this.late = this.onTime = 0;
    this.proven = false;
    this.reason = reason;
  }

  private canStep(step: Step, dir: 1 | -1): boolean {
    if (step === 'scale' && !this.dynamicScale) return false;
    const next = (step === 'scale' ? this.scaleIdx : this.tierIdx) + dir;
    return next >= 0 && next < (step === 'scale' ? RENDER_SCALE_STEPS : TIERS).length;
  }

  private move(step: Step, dir: 1 | -1): void {
    if (step === 'scale') this.scaleIdx += dir;
    else this.tierIdx += dir;
    this.settle();
  }

  private lower(reason: string): boolean {
    const order: Step[] = this.pixelsHelp ? ['scale', 'tier'] : ['tier', 'scale'];
    const step = order.find((s) => this.canStep(s, 1));
    if (!step) return false;
    this.move(step, 1);
    this.reason = reason;
    return true;
  }

  /** Effects come back before resolution, the reverse of how they went. */
  private raise(gpu: number): void {
    const step = (['tier', 'scale'] as const).find((s) => this.canStep(s, -1));
    if (!step) {
      this.reason = this.capMs ? 'on time at the display cap' : 'on time';
      return;
    }
    if (gpu > 0) {
      // The timer says whether there is room, so do not try a step that will not fit.
      const growth = step === 'scale'
        ? (RENDER_SCALE_STEPS[this.scaleIdx - 1] / RENDER_SCALE_STEPS[this.scaleIdx]) ** 2
        : 1.4;
      if (gpu * growth > this.budgetMs * GPU_BUSY) return;
    }
    this.move(step, -1);
    this.raised = step;
    this.sinceRaise = 0;
    this.reason = 'headroom: stepping up';
  }

  private undoRaise(): void {
    this.move(this.raised!, 1);
    this.raised = null;
    this.raiseAfter = Math.min(RAISE_WINDOWS_MAX, this.raiseAfter * 2);
    this.reason = 'step up did not hold';
  }

  /** Everything shed and still late: if a step up costs nothing, this is a cap, not load. */
  private tryUnstick(mean: number): void {
    const step = (['tier', 'scale'] as const).find((s) => this.canStep(s, -1));
    if (!step) return;
    this.beforeMs = mean;
    this.move(step, -1);
    this.raised = step;
    this.unsticking = true;
  }

  private endUnstick(mean: number): void {
    this.unsticking = false;
    if (mean > this.beforeMs * SLOWER) {
      this.undoRaise();
      this.stuckAfter = Math.min(RAISE_WINDOWS_MAX, this.stuckAfter * 2);
      return;
    }
    this.raised = null;
    this.setCap(this.beforeMs, 'more work was no slower: display cap');
  }
}
