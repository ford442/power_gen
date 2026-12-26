/**
 * The focus bench's telemetry, sampled along the timeline, so that a branch can
 * show the run it replaced: two analysis runs on one time axis (seconds from
 * the branch point), the previous one drawn as the overlay ghost.
 */
import { DEVICE_CATALOG } from '../../generated/device-catalog';
import { addRun } from '../analysis/run-store';
import type { RecordedRun } from '../analysis/run-types';
import { SEG_READERS } from '../experiments/seg-readers';
import { devicePhysics } from '../session/apply-wasm-plant';
import type { LabSession } from '../session/lab-session';
import { segOperator } from '../seg-operator-state';

export const TRACE_HZ = 10;
/** Shared history shown before the branch point, s. */
const LEAD_S = 10;

interface Sample {
  t: number;
  values: number[];
}

function readValues(session: LabSession, focus: string, keys: readonly string[]): number[] {
  if (focus === 'seg') {
    const telemetry = segOperator.computeTelemetry(0);
    return keys.map((k) => SEG_READERS[k]?.(telemetry) ?? Number.NaN);
  }
  const state = devicePhysics(session.devices[focus]) as unknown as Record<string, unknown> | null;
  return keys.map((k) => (typeof state?.[k] === 'number' ? (state[k] as number) : Number.NaN));
}

export class BranchTrace {
  private focus = '';
  private keys: string[] = [];
  private samples: Sample[] = [];
  private branches = 0;
  /** The run still growing since the last branch. */
  private live: { run: RecordedRun; at: number; unsent: number } | null = null;
  compare: [string, string] | null = null;

  clear(): void {
    this.focus = '';
    this.keys = [];
    this.samples = [];
    this.live = null;
    this.compare = null;
  }

  /** Drop samples the history no longer reaches. */
  trim(start: number): void {
    const keep = this.samples.findIndex((s) => s.t >= start);
    if (keep > 0) this.samples.splice(0, keep);
  }

  sample(t: number, focus: string, session: LabSession): void {
    if (focus !== this.focus) {
      this.focus = focus;
      this.keys = [...(DEVICE_CATALOG.find((d) => d.id === focus)?.telemetryKeys ?? [])];
      this.samples = [];
      this.live = null;
    }
    const bucket = Math.floor(t * TRACE_HZ + 1e-6);
    const last = this.samples[this.samples.length - 1];
    if (!this.keys.length || (last && Math.floor(last.t * TRACE_HZ + 1e-6) === bucket)) return;
    const sample = { t, values: readValues(session, focus, this.keys) };
    this.samples.push(sample);

    const live = this.live;
    if (!live) return;
    live.run.rows.push(row(sample, live.at));
    // The panel redraws on every addRun: twice a second is plenty.
    if (++live.unsent >= TRACE_HZ / 2) {
      live.unsent = 0;
      addRun(live.run);
    }
  }

  /** Call before the frames after `at` are dropped. */
  branch(at: number, session: LabSession): void {
    const from = this.samples.filter((s) => s.t >= at - LEAD_S);
    this.samples = this.samples.filter((s) => s.t <= at + 1e-9);
    this.live = null;
    if (!this.keys.length || !from.length) {
      this.compare = null;
      return;
    }
    const n = ++this.branches;
    const label = DEVICE_CATALOG.find((d) => d.id === this.focus)?.label ?? this.focus;
    const run = (id: string, title: string, samples: Sample[]): RecordedRun => ({
      id,
      experimentId: null,
      title,
      startedAt: new Date().toISOString(),
      runner: 'live',
      backend: session.plantBatch?.useWasm ? 'mixed' : 'js',
      hz: TRACE_HZ,
      columns: ['t', ...this.keys],
      rows: samples.map((s) => row(s, at))
    });
    const previous = run(`timeline-${n}-previous`, `${label}: before branch ${n}`, from);
    const branch = run(`timeline-${n}-branch`, `${label}: branch ${n}`, from.filter((s) => s.t <= at + 1e-9));
    addRun(previous);
    addRun(branch);
    this.live = { run: branch, at, unsent: 0 };
    this.compare = [branch.id, previous.id];
  }
}

/** Times on a shared grid, so the two runs line up sample for sample. */
function row(sample: Sample, at: number): number[] {
  const t = (Math.floor(sample.t * TRACE_HZ + 1e-6) - Math.floor(at * TRACE_HZ + 1e-6)) / TRACE_HZ;
  return [t, ...sample.values];
}
