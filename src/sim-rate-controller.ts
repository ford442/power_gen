/**
 * SimRateController — decouples simulation tick rate from render rate and
 * provides speed-scaled visual feedback parameters.
 *
 * At speedMult ≤ 3× the controller returns a single variable-length step per
 * render frame.  Above 3× it switches to fixed substeps (1/60 s each, up to
 * MAX_SUBSTEPS per frame) so physics and visuals scale smoothly without
 * introducing large discontinuities.
 *
 * Optional load hints (qualityLevel, frameTimeMs, gpuTimeMs) reduce substeps
 * when the frame is already expensive so 5–20× speed doesn't thrash mid-tier GPUs.
 */
/**
 * The longest wall-clock gap one frame may hand the plant, in seconds (#281).
 * `requestAnimationFrame` stops in a background tab; the first frame after a
 * 10-minute absence — or the very first frame, whose "previous" time is 0 —
 * used to carry that whole gap as one step (a 600 s plant step at the default
 * 1× speed). Past this the simulation runs slower than the wall clock instead
 * of jumping: the plant resumes where it was.
 */
export const MAX_FRAME_DT = 0.25;

/** A frame delta (seconds) made safe for the plant: finite, never negative, never over {@link MAX_FRAME_DT}. */
export function clampFrameDelta(dt: number): number {
  return Number.isFinite(dt) ? Math.min(Math.max(dt, 0), MAX_FRAME_DT) : 0;
}

export interface SimRateLoad {
  qualityLevel?: number;
  frameTimeMs?: number;
  gpuTimeMs?: number;
}

export class SimRateController {
  private _speedMult: number;
  private _accumulator: number;
  readonly FIXED_DT: number;
  readonly MAX_SUBSTEPS: number;
  /** Effective substep budget after quality/frame-time scaling (debug). */
  lastMaxSubsteps: number;

  constructor() {
    this._speedMult = 1.0;
    this._accumulator = 0;
    this.FIXED_DT = 1 / 60;
    this.MAX_SUBSTEPS = 6;
    this.lastMaxSubsteps = 6;
  }

  /**
   * Cap fixed substeps from quality tier and recent frame cost.
   */
  private _effectiveMaxSubsteps(load: SimRateLoad = {}): number {
    let max = this.MAX_SUBSTEPS;
    const q = load.qualityLevel;
    if (typeof q === 'number') {
      if (q < 0.45) max = Math.min(max, 2);
      else if (q < 0.7) max = Math.min(max, 3);
      else if (q < 0.9) max = Math.min(max, 4);
    }
    const frameMs = load.frameTimeMs;
    if (typeof frameMs === 'number' && frameMs > 0) {
      if (frameMs > 28) max = Math.min(max, 1);       // < ~35 FPS
      else if (frameMs > 22) max = Math.min(max, 2);  // < ~45 FPS
      else if (frameMs > 18) max = Math.min(max, 3);
    }
    const gpuMs = load.gpuTimeMs;
    if (typeof gpuMs === 'number' && gpuMs > 12) {
      max = Math.min(max, 2);
    }
    this.lastMaxSubsteps = Math.max(1, max);
    return this.lastMaxSubsteps;
  }

  /**
   * Call once per render frame.
   * @param wallDt  Real elapsed time in seconds.
   * @param speedMult  Current simulation speed multiplier.
   * @returns Array of dt values (seconds) to simulate this frame.
   */
  tick(wallDt: number, speedMult: number, load: SimRateLoad = {}): number[] {
    this._speedMult = speedMult;
    wallDt = clampFrameDelta(wallDt);
    // A held (paused) frame steps nothing — not even a remainder the substep cap left behind.
    if (wallDt === 0) return [];
    const maxSub = this._effectiveMaxSubsteps(load);

    if (speedMult <= 3) {
      // Under load, clamp the single step so physics doesn't run away while rendering stalls.
      let dt = wallDt * speedMult;
      if (typeof load.frameTimeMs === 'number' && load.frameTimeMs > 28) {
        dt = Math.min(dt, this.FIXED_DT * 2);
      }
      return [dt];
    }

    // Fixed-substep regime: accumulate scaled time and drain in FIXED_DT chunks
    this._accumulator += wallDt * speedMult;
    const steps: number[] = [];
    let count = 0;
    while (this._accumulator >= this.FIXED_DT && count < maxSub) {
      steps.push(this.FIXED_DT);
      this._accumulator -= this.FIXED_DT;
      count++;
    }
    // Prevent spiral-of-death: discard excess accumulation
    if (this._accumulator > this.FIXED_DT * maxSub) {
      this._accumulator = 0;
    }
    return steps.length ? steps : [];
  }

  get speedMult(): number { return this._speedMult; }

  /** Scaled time not yet drained into fixed substeps (the timeline saves and restores it). */
  get accumulator(): number { return this._accumulator; }
  set accumulator(seconds: number) { this._accumulator = Number.isFinite(seconds) ? Math.max(0, seconds) : 0; }

  /** Particle density scale capped at 3× (pow curve feels natural) */
  get particleScale(): number {
    return Math.min(3.0, Math.pow(this._speedMult, 0.6));
  }

  /** Corona / emissive intensity boost: pow(speedMult, 1.3) */
  get coronaIntensity(): number {
    return Math.pow(this._speedMult, 1.3);
  }

  /** Bloom extraction threshold — stays high so only bright plasma blooms */
  get bloomThreshold(): number {
    return Math.max(0.45, 0.72 - (this._speedMult - 1) * 0.022);
  }

  /** Bloom composite strength — restrained baseline, modest overdrive flare */
  get bloomStrength(): number {
    return Math.min(1.6, 0.9 + (this._speedMult - 1) * 0.07);
  }

  /**
   * Number of energy arcs to trigger this frame.
   * @param base  Arc count at 1× speed.
   */
  arcCount(base = 4): number {
    if (this._speedMult <= 3) return base;
    return Math.round(base * Math.pow(this._speedMult / 3, 1.5));
  }

  /** True when speedMult > 7 (overdrive) */
  get isOverdrive(): boolean { return this._speedMult > 7; }

  /** CSS hue for tachometer bar: green → amber → red */
  get tachHue(): number {
    if (this._speedMult < 3) return 120;
    if (this._speedMult < 7) return 60;
    return 0;
  }

  /** Tachometer bar fill fraction 0–1 */
  get tachFill(): number {
    return Math.min(1, this._speedMult / 20);
  }
}
