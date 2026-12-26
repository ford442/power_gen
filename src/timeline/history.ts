/**
 * The timeline's ring buffer (docs/TIMELINE.md): segments of about a second,
 * each a full plant keyframe plus the log of the frames after it. No DOM, no
 * session — recording lives in timeline.ts.
 *
 * A frame does not store every plant. It stores which plants stepped over its
 * substeps, and whatever else changed (knobs, coupling writes, the C++ or
 * circuit plant's output). Replaying a segment re-runs the same
 * `stepDevicePhysicsBatch` calls from the keyframe, so the state at any
 * recorded frame comes back bit-identical.
 */
import {
  createDevicePhysicsState,
  stepDevicePhysicsBatch,
  type DevicePhysicsState
} from '../renderers/shared/device-physics';
import { getHeronLayout } from '../heron-layout';
import {
  deviceStateKeys,
  loadDeviceState,
  type DeviceStateValues,
  type OperatorSnapshot
} from '../session/plant-snapshot';

/** Seconds between keyframes (lab time). */
export const KEYFRAME_PERIOD_S = 1;
/** How far back the buffer reaches, lab seconds. */
export const HISTORY_SECONDS = 300;
/** Memory bound for fast displays and long paused editing: 300 s at 150 Hz. */
export const HISTORY_FRAMES = 45_000;
/** A segment is closed early past this many frames (paused edits add no time). */
const SEGMENT_FRAMES = 240;

/** A change of one plant that no recorded step reproduces. */
export interface Writes {
  id: string;
  values: DeviceStateValues;
}

/** A device id: step that plant over the frame's batch. */
export type Op = Writes | string;

/** Session state outside the plants, after a frame. */
export interface SessionMarks {
  /** Timeline position (lab seconds recorded since the buffer started). */
  t: number;
  /** The telemetry session clock. */
  sim: number;
  operator: OperatorSnapshot;
  /** SimRateController's undrained substep time. */
  accumulator: number;
  /** WebGPU keeps the live solar charge on the device, not the plant. */
  battery: number | null;
}

export interface FrameRecord extends SessionMarks {
  steps: readonly number[];
  drive: number;
  heronLayoutId: string | null;
  /** The C++ plant mode that stepped this frame, or null. */
  cppMode: number | null;
  focus: string;
  ops: Op[];
}

export interface Keyframe extends SessionMarks {
  focus: string;
  /** Every JS plant: {@link packDeviceState} vectors. */
  states: Map<string, Float64Array>;
  /** The C++ focus plant's `plantSave` vector (arrives late from a worker). */
  cpp: { mode: number; values: Float32Array } | null;
}

export interface Segment {
  key: Keyframe;
  frames: FrameRecord[];
}

/** A place in the buffer: `count` frames of `segments[segment]` applied. */
export interface Position {
  segment: number;
  count: number;
}

/** The changed values between two packed vectors, or null. */
export function diffState(id: string, prev: Float64Array | undefined, next: Float64Array): DeviceStateValues | null {
  const keys = deviceStateKeys(id);
  let out: DeviceStateValues | null = null;
  for (let i = 0; i < next.length; i++) {
    if (prev && Object.is(prev[i], next[i])) continue;
    // A slot that is absent on both sides is not a change.
    if (!prev && Number.isNaN(next[i])) continue;
    (out ??= {})[keys[i]] = next[i];
  }
  return out;
}

export class History {
  segments: Segment[] = [];
  private frameCount = 0;

  constructor(
    readonly maxSeconds: number = HISTORY_SECONDS,
    readonly maxFrames: number = HISTORY_FRAMES
  ) {}

  get empty(): boolean {
    return this.segments.length === 0;
  }

  /** Oldest reachable timeline time. */
  get start(): number {
    return this.segments[0]?.key.t ?? 0;
  }

  /** Newest recorded timeline time. */
  get end(): number {
    const last = this.segments[this.segments.length - 1];
    if (!last) return 0;
    return last.frames.length ? last.frames[last.frames.length - 1].t : last.key.t;
  }

  clear(): void {
    this.segments = [];
    this.frameCount = 0;
  }

  /** Whether the next frame should become a keyframe instead of a log entry. */
  wantsKeyframe(t: number, focus: string): boolean {
    const last = this.segments[this.segments.length - 1];
    if (!last) return true;
    return t - last.key.t >= KEYFRAME_PERIOD_S - 1e-9 || last.frames.length >= SEGMENT_FRAMES || last.key.focus !== focus;
  }

  open(key: Keyframe): void {
    this.segments.push({ key, frames: [] });
    // Drop whole segments once the rest still spans the whole window.
    while (
      this.segments.length > 1
      && (key.t - this.segments[1].key.t >= this.maxSeconds || this.frameCount > this.maxFrames)
    ) {
      this.frameCount -= this.segments.shift()!.frames.length;
    }
  }

  push(frame: FrameRecord): void {
    this.segments[this.segments.length - 1].frames.push(frame);
    this.frameCount++;
  }

  /** The last recorded place at or before `t` (clamped to the buffer). */
  locate(t: number): Position {
    let segment = 0;
    for (let i = this.segments.length - 1; i > 0; i--) {
      if (this.segments[i].key.t <= t + 1e-9) {
        segment = i;
        break;
      }
    }
    const frames = this.segments[segment]?.frames ?? [];
    let count = 0;
    while (count < frames.length && frames[count].t <= t + 1e-9) count++;
    return { segment, count };
  }

  /** The place one recorded frame after `pos`, or `pos` itself at the end. */
  after(pos: Position): Position {
    if (pos.count < this.segments[pos.segment].frames.length) return { segment: pos.segment, count: pos.count + 1 };
    return pos.segment + 1 < this.segments.length ? { segment: pos.segment + 1, count: 0 } : pos;
  }

  /** The marks (time, operator, …) at a place. */
  marks(pos: Position): SessionMarks {
    const seg = this.segments[pos.segment];
    return pos.count ? seg.frames[pos.count - 1] : seg.key;
  }

  /** Forget everything after `pos`. */
  truncate(pos: Position): void {
    this.segments.length = pos.segment + 1;
    this.segments[pos.segment].frames.length = pos.count;
    this.frameCount = this.segments.reduce((n, s) => n + s.frames.length, 0);
  }

  /** Every JS plant at `pos`: the keyframe, then the logged frames re-run. */
  rebuild(pos: Position): Map<string, DevicePhysicsState> {
    const seg = this.segments[pos.segment];
    const plants = new Map<string, DevicePhysicsState>();
    for (const [id, packed] of seg.key.states) {
      const state = createDevicePhysicsState(id);
      loadDeviceState(id, state, packed);
      plants.set(id, state);
    }
    for (let i = 0; i < pos.count; i++) replayFrame(plants, seg.frames[i]);
    return plants;
  }
}

/** Apply one logged frame to scratch plants. */
export function replayFrame(plants: Map<string, DevicePhysicsState>, frame: FrameRecord): void {
  for (const op of frame.ops) {
    if (typeof op === 'string') {
      const state = plants.get(op);
      if (!state) continue;
      const opts = op === 'heron' && frame.heronLayoutId ? { heronLayout: getHeronLayout(frame.heronLayoutId) } : {};
      stepDevicePhysicsBatch(state, frame.steps, frame.drive, opts);
    } else {
      const state = plants.get(op.id);
      if (state) loadDeviceState(op.id, state, op.values);
    }
  }
}
