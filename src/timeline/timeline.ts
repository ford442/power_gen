/**
 * Timeline (docs/TIMELINE.md) — records the running lab, rewinds it, and
 * branches from a past moment. One per session, loaded as a lazy chunk.
 *
 *   live     every frame is logged (history.ts)
 *   rewound  `seek` shows a past state with the clock paused; nothing is logged
 *   branch   running again from a past moment: the later frames are dropped
 *            (their trace stays in the analysis panel) and recording goes on
 *
 * Rewind is off while a hardware twin is connected, while a live experiment
 * holds the clock, and during telemetry file replay. Simulated, not metrology.
 */
import type { LabSession, LabTimelineTap } from '../session/lab-session';
import { devicePhysics } from '../session/apply-wasm-plant';
import {
  DEVICE_STATE_LAYOUT,
  captureOperatorState,
  loadDeviceState,
  packDeviceState,
  restoreOperatorState,
  type OperatorSnapshot
} from '../session/plant-snapshot';
import { plantStepTap, type DevicePhysicsState, type PlantStepTap } from '../renderers/shared/device-physics';
import { OPERATOR_STATUS, segOperator } from '../seg-operator-state';
import { telemetryHub } from '../telemetry-hub';
import { reportAppError } from '../app-error';
import { History, diffState, type Op, type Position, type SessionMarks } from './history';
import { captureCppPlant, restoreCppPlant } from './cpp-plant';
import { BranchTrace } from './trace';

const STATUSES = Object.values(OPERATOR_STATUS) as string[];

export interface TimelineStatus {
  /** Oldest and newest reachable timeline times, s. */
  start: number;
  end: number;
  /** The time on show while rewound; null when live. */
  at: number | null;
  /** Why rewinding is unavailable, or null. */
  blocked: string | null;
  /** Something the last branch had to restart, or ''. */
  notice: string;
  /** Analysis run ids `[branch, previous]` of the last branch, or null. */
  compare: [string, string] | null;
}

/** The parts of a frame gathered before the session publishes it. */
interface OpenFrame {
  ops: Op[];
  heronLayoutId: string | null;
}

export class Timeline implements LabTimelineTap {
  readonly history: History;
  readonly trace = new BranchTrace();
  /** Each plant as last seen: a difference from it is a change to log. */
  private shadow = new Map<string, Float64Array>();
  private operator: OperatorSnapshot | null = null;
  private frame: OpenFrame | null = null;
  private now = 0;
  private review: { pos: Position; t: number } | null = null;
  private notice = '';
  private listeners = new Set<() => void>();
  private failed = false;

  constructor(private readonly session: LabSession, history = new History()) {
    this.history = history;
  }

  attach(): void {
    this.session.timeline = this;
    plantStepTap.current = this.onStep;
  }

  detach(): void {
    if (this.session.timeline === this) this.session.timeline = null;
    if (plantStepTap.current === this.onStep) plantStepTap.current = null;
  }

  status(): TimelineStatus {
    return {
      start: this.history.start,
      end: this.history.end,
      at: this.review?.t ?? null,
      blocked: this.blockedReason(),
      notice: this.notice,
      compare: this.trace.compare
    };
  }

  /** Mode changes (rewound, back to live, branched). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  blockedReason(): string | null {
    if (this.failed) return 'Recording stopped after an error';
    if (this.session.hardwareBridge.isConnected) return 'Rewind is off while a hardware twin is connected';
    if (this.session.experimentClock) return 'Rewind is off while an experiment runs';
    if (telemetryHub.isReplayMode()) return 'Rewind is off during file replay';
    return null;
  }

  /** Show the recorded state at `t` (clamped to the buffer). The clock pauses. */
  seek(t: number): boolean {
    if (this.blockedReason() || this.history.empty) return false;
    this.show(this.history.locate(Math.min(this.history.end, Math.max(this.history.start, t))));
    return true;
  }

  /** While rewound: one recorded frame forward, ending back at the latest. */
  stepForward(): void {
    if (!this.review) return;
    const { pos } = this.review;
    const next = this.history.after(pos);
    if (next.segment === pos.segment && next.count === pos.count) this.backToLatest();
    else this.show(next);
  }

  /** Return to the newest recorded state (changes made while rewound are dropped). */
  backToLatest(): void {
    if (!this.review) return;
    this.show(this.history.locate(this.history.end));
    this.review = null;
    this.changed();
  }

  /** Run again from the moment on show. */
  resume(): void {
    this.branch();
    this.session.clock.setPaused(false);
  }

  /** Forget everything recorded. */
  reset(): void {
    this.history.clear();
    this.trace.clear();
    this.shadow.clear();
    this.operator = null;
    this.frame = null;
    this.review = null;
    this.now = 0;
    this.notice = '';
    this.changed();
  }

  // ── recording (LabTimelineTap) ────────────────────────────────────────────

  frameStart(): void {
    this.guard(() => this.startFrame());
  }

  frameEnd(dt: number): void {
    this.guard(() => this.endFrame(dt));
  }

  /** The recorder is an extra: if it throws, it stops and the lab runs on. */
  private guard<T>(run: () => T): T | undefined {
    try {
      return run();
    } catch (err) {
      this.detach();
      this.frame = null;
      this.failed = true;
      reportAppError('timeline', err);
      this.changed();
      return undefined;
    }
  }

  private startFrame(): void {
    this.frame = null;
    if (telemetryHub.isReplayMode()) {
      if (!this.history.empty) this.reset();
      return;
    }
    if (this.review) {
      // A rig cannot go back in time; a running clock or a new experiment carries on from here.
      if (this.session.hardwareBridge.isConnected) this.backToLatest();
      else if (this.session.experimentClock || !this.session.clock.held) this.branch();
      if (this.review) return;
    }
    this.frame = { ops: [], heronLayoutId: null };
    this.collectWrites(this.frame.ops);
  }

  private endFrame(dt: number): void {
    const frame = this.frame;
    this.frame = null;
    const batch = this.session.plantBatch;
    if (!frame || !batch) return;
    this.collectWrites(frame.ops);
    const captured = captureOperatorState(segOperator);
    const operatorChanged = !this.operator || !sameOperator(this.operator, captured);
    if (operatorChanged) this.operator = captured;
    // A paused frame in which nothing changed is not worth a record.
    if (!(dt > 0) && !operatorChanged && !frame.ops.length) return;

    this.now += Math.max(0, dt);
    const focus = this.session.plantFocus();
    const cppMode = batch.useWasm ? DEVICE_STATE_LAYOUT[focus]?.wasmMode ?? null : null;
    const marks: SessionMarks = {
      t: this.now,
      sim: telemetryHub.getSimTimeS(),
      operator: this.operator!,
      accumulator: this.session.simRateController.accumulator,
      battery: this.solar()?.batteryCharge ?? null
    };
    if (this.history.wantsKeyframe(this.now, focus)) {
      const key = { ...marks, focus, states: new Map(this.shadow), cpp: null };
      this.history.open(key);
      if (cppMode !== null) captureCppPlant(this.session, key, cppMode);
      this.trace.trim(this.history.start);
    } else {
      this.history.push({
        ...marks,
        steps: batch.simSteps,
        drive: batch.drive,
        heronLayoutId: frame.heronLayoutId,
        cppMode,
        focus,
        ops: frame.ops
      });
    }
    this.trace.sample(this.now, focus, this.session);
  }

  private readonly onStep: PlantStepTap = (...args) => {
    const after = this.guard(() => this.logStep(...args));
    return after && (() => { this.guard(after); });
  };

  private logStep(...[state, simSteps, drive, opts]: Parameters<PlantStepTap>): ReturnType<PlantStepTap> {
    const frame = this.frame;
    const batch = this.session.plantBatch;
    // Only live plants over this frame's batch are re-run; the rest is logged as writes.
    if (!frame || !batch || simSteps !== batch.simSteps || drive !== batch.drive || !simSteps.length) return undefined;
    const id = state.deviceId;
    if (state._circuitOwned || !DEVICE_STATE_LAYOUT[id] || devicePhysics(this.session.devices[id]) !== state) return undefined;
    this.collectPlant(id, state, frame.ops);
    if (id === 'heron') frame.heronLayoutId = opts.heronLayout?.id ?? null;
    frame.ops.push(id);
    return () => { this.shadow.set(id, packDeviceState(id, state)); };
  }

  private *livePlants(): IterableIterator<[string, DevicePhysicsState]> {
    for (const [id, device] of Object.entries(this.session.devices)) {
      const state = devicePhysics(device);
      if (state && DEVICE_STATE_LAYOUT[id]) yield [id, state];
    }
  }

  private collectPlant(id: string, state: DevicePhysicsState, ops: Op[]): void {
    const current = packDeviceState(id, state);
    const values = diffState(id, this.shadow.get(id), current);
    if (!values) return;
    ops.push({ id, values });
    this.shadow.set(id, current);
  }

  private collectWrites(ops: Op[]): void {
    for (const [id, state] of this.livePlants()) this.collectPlant(id, state, ops);
  }

  private solar(): { batteryCharge?: number } | null {
    const device = this.session.devices.solar;
    return typeof device?.batteryCharge === 'number' ? device : null;
  }

  // ── rewind and branch ─────────────────────────────────────────────────────

  private show(pos: Position): void {
    const session = this.session;
    if (!this.review) session.clock.setPaused(true);
    this.frame = null;
    this.notice = '';
    const marks = this.history.marks(pos);
    const past = this.history.rebuild(pos);
    for (const [id, state] of this.livePlants()) {
      const then = past.get(id);
      if (!then) continue;
      loadDeviceState(id, state, packDeviceState(id, then));
      this.shadow.set(id, packDeviceState(id, state));
    }
    restoreOperatorState(segOperator, marks.operator, STATUSES);
    this.operator = marks.operator;
    const solar = this.solar();
    if (solar && marks.battery !== null) solar.batteryCharge = marks.battery;
    session.segOmega = segOperator.physics.segOmega;
    session.corona = segOperator.physics.corona;
    telemetryHub.setSimTimeS(marks.sim);
    session.plantWorker?.cancel();
    this.review = { pos, t: marks.t };
    session.publishModeTelemetry();
    this.changed();
  }

  private branch(): void {
    const review = this.review;
    if (!review) return;
    this.review = null;
    const marks = this.history.marks(review.pos);
    // Carrying on from the newest frame is not a branch: nothing is lost.
    if (marks.t < this.history.end - 1e-9) {
      this.trace.branch(marks.t, this.session);
      const segment = this.history.segments[review.pos.segment];
      restoreCppPlant(this.session, segment, review.pos.count);
      this.history.truncate(review.pos);
      this.now = marks.t;
      this.session.simRateController.accumulator = marks.accumulator;
      if (this.session.circuit) {
        this.session.circuit.reset?.();
        this.notice = 'Circuit restarted from its initial conditions';
      }
      this.session.plantWorker?.cancel();
    }
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

function sameOperator(a: OperatorSnapshot, b: OperatorSnapshot): boolean {
  for (const key of Object.keys(b) as (keyof OperatorSnapshot)[]) {
    if (key !== 'physics' && !Object.is(a[key], b[key])) return false;
  }
  const names = Object.keys(b.physics);
  return names.length === Object.keys(a.physics).length && names.every((k) => Object.is(a.physics[k], b.physics[k]));
}
