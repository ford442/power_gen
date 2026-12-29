/**
 * SessionClock — pause, single step and slow motion, one clock for both
 * renderers.
 *
 * A backend hands each frame's wall-clock delta to `frame()` and uses the
 * returned **lab** delta for everything simulated: the plant, particles,
 * shader time, liquids, energy pipes and the telemetry publish. Only the
 * camera (and the frame-cost profiler) keep the wall delta, so a frozen bench
 * can still be orbited.
 *
 * No DOM here: the transport bar (src/timeline/) drives it.
 */

/** One step while paused, in lab seconds. */
export const CLOCK_STEP_S = 1 / 60;
export const RATE_MIN = 0.1;
export const RATE_MAX = 1;
/** Slow-motion stops of the transport bar and the `[` `]` keys. */
export const RATE_STOPS = [0.1, 0.25, 0.5, 1] as const;

export class SessionClock {
  private _paused = false;
  private _rate = 1;
  private _queuedSteps = 0;
  private _stepping = false;
  private _elapsed = 0;
  private _fixedStep: number | null = null;
  private listeners = new Set<() => void>();

  get paused(): boolean { return this._paused; }

  /** Lab seconds this clock has handed out: the time base of mesh animation. */
  get elapsed(): number { return this._elapsed; }

  /** Lab seconds per wall second while running (0.1–1). */
  get rate(): number { return this._rate; }

  /** The current frame is a single step taken while paused. */
  get stepping(): boolean { return this._stepping; }

  /** The current frame advances nothing: paused, and not a step. */
  get held(): boolean { return this._paused && !this._stepping; }

  setPaused(paused: boolean): void {
    if (paused === this._paused) return;
    this._paused = paused;
    this._queuedSteps = 0;
    this._stepping = false;
    this.changed();
  }

  toggle(): void {
    this.setPaused(!this._paused);
  }

  /** Advance one step on the next frame; pauses first if running. */
  step(): void {
    this.setPaused(true);
    this._queuedSteps++;
  }

  setRate(rate: number): void {
    if (!Number.isFinite(rate)) return;
    const next = Math.min(RATE_MAX, Math.max(RATE_MIN, rate));
    if (next === this._rate) return;
    this._rate = next;
    this.changed();
  }

  /** The next slower (`-1`) or faster (`+1`) stop. */
  nudgeRate(direction: -1 | 1): void {
    const stops = direction < 0 ? [...RATE_STOPS].reverse() : RATE_STOPS;
    const next = stops.find((s) => direction * (s - this._rate) > 1e-9);
    if (next !== undefined) this.setRate(next);
  }

  /** Lab seconds every running frame advances whatever it took, or null (wall time × rate). */
  get fixedStep(): number | null { return this._fixedStep; }

  /** The benchmark's clock: frame n is the same simulated moment on every machine. */
  setFixedStep(seconds: number | null): void {
    this._fixedStep = seconds;
  }

  /** Call once per frame with the (clamped) wall delta; returns the lab delta. */
  frame(wallDt: number): number {
    this._stepping = this._paused && this._queuedSteps > 0;
    if (this._stepping) this._queuedSteps--;
    const dt = !this._paused ? this._fixedStep ?? wallDt * this._rate : this._stepping ? CLOCK_STEP_S : 0;
    this._elapsed += dt;
    return dt;
  }

  /** Paused / rate changes (the transport bar repaints on these). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
