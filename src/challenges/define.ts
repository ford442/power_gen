/**
 * Challenge mode — the `*.challenge.json` format and its pure rules.
 *
 * A challenge is a goal on one bench: which values the learner may change,
 * what must be true of the run (`expect` blocks, src/experiments/expect.ts),
 * hints, one prediction to make first and an optional score. Running one is
 * running an experiment: `buildExperiment` turns a challenge and the learner's
 * values into an ExperimentDef, so the live and headless runners judge it with
 * the same code as any other experiment. No DOM, storage or clock here.
 */
import { evaluateExpect, reduceWindow, windowColumn, type Table } from '../experiments/expect';
import { knobSpec } from '../experiments/knobs';
import type { ExpectDef, ExperimentDef, ExperimentStep, KnobValue, StatKind } from '../experiments/types';
import type { ExpectResult, RecordedRun } from '../analysis/run-types';

/** How a number is shown: `value × scale`, to `digits` places, with `unit`. */
export interface Display {
  scale?: number;
  unit?: string;
  digits?: number;
}

export interface ChallengeControl {
  id: string;
  label: string;
  /** Experiment knob ids written together with this control's value. */
  knobs: string[];
  /** The starting value — chosen so the goal is not already met. */
  start: number;
  /** A slider … */
  min?: number;
  max?: number;
  step?: number;
  display?: Display;
  /** … or a pick-list. */
  choices?: { value: number; label: string }[];
}

export interface ChallengeMeasure extends Display {
  key: string;
  of: StatKind;
}

export interface ChallengeDef {
  challengeVersion: 1;
  id: string;
  title: string;
  goal: string;
  /** LabConfig fields the run starts from; `mode` is the bench. */
  config: { mode: string; circuit?: string };
  /** Knob values the learner cannot change. */
  fixed?: Record<string, KnobValue>;
  /** Run length, seconds of session clock. */
  duration: number;
  /** Headless step, seconds (default 1/60). */
  dt?: number;
  record: string[];
  /** Record from here (default 0) — past a circuit's start-up. */
  recordFrom?: number;
  hz?: number;
  controls: ChallengeControl[];
  /** Every one must pass. Each needs a `label`. */
  pass: ExpectDef[];
  hints: string[];
  predict: ChallengeMeasure & { prompt: string };
  score?: ChallengeMeasure & { label: string; better: 'higher' | 'lower' };
}

export type ControlValues = Record<string, number>;

export interface Verdict {
  passed: boolean;
  conditions: ExpectResult[];
  /** The predicted quantity, in the run's own units (NaN when not recorded). */
  measured: number;
  /** Null without a `score`, or when the run did not pass. */
  score: number | null;
}

export const CHALLENGE_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;

/** Fails loudly on a malformed definition (shipped files; the test runs them all). */
export function validateChallenge(raw: unknown): ChallengeDef {
  const d = raw as ChallengeDef;
  const bad = (why: string): never => {
    throw new Error(`challenge ${JSON.stringify(d?.id)}: ${why}`);
  };
  if (!d || typeof d !== 'object') throw new Error('challenge: not an object');
  if (d.challengeVersion !== 1) bad('challengeVersion must be 1');
  if (!CHALLENGE_ID_RE.test(d.id ?? '')) bad('id must be lower-case words joined by dashes');
  if (!d.title || !d.goal) bad('needs a title and a goal');
  if (!d.config?.mode) bad('needs config.mode');
  if (!(d.duration > 0)) bad('duration must be > 0');
  if (!d.record?.length) bad('needs record keys');
  if (!d.hints?.length) bad('needs at least one hint');
  if (!d.pass?.length) bad('needs a pass condition');
  for (const p of d.pass) {
    const key = p.stat?.key ?? p.ratio?.num;
    if (!p.label) bad('every pass condition needs a label');
    if (!key || !d.record.includes(key)) bad(`pass "${p.label}" must judge a recorded key`);
  }
  if (!d.predict?.prompt || !d.record.includes(d.predict.key)) bad('predict needs a prompt and a recorded key');
  if (d.score && !d.record.includes(d.score.key)) bad('score must use a recorded key');
  const ids = new Set<string>();
  if (!d.controls?.length) bad('needs a control');
  for (const c of d.controls) {
    if (!c.id || !c.label || ids.has(c.id)) bad(`control ${JSON.stringify(c.id)}: needs a unique id and a label`);
    ids.add(c.id);
    if (!c.knobs?.length) bad(`control ${c.id}: no knobs`);
    const values = c.choices ? c.choices.map((x) => x.value) : [c.min!, c.max!];
    if (!c.choices && !(c.min! < c.max! && c.step! > 0)) bad(`control ${c.id}: needs min < max and step > 0, or choices`);
    for (const k of c.knobs) {
      const spec = knobSpec(k);
      if (!spec) bad(`control ${c.id}: unknown knob ${k}`);
      if (values.some((v) => !(v >= spec!.min && v <= spec!.max))) bad(`control ${c.id}: outside ${k}'s range`);
    }
    if (snapValue(c, c.start) !== c.start) bad(`control ${c.id}: start is not a value it can take`);
  }
  for (const k of Object.keys(d.fixed ?? {})) if (!knobSpec(k)) bad(`fixed: unknown knob ${k}`);
  return d;
}

/** The nearest value the control can take; its start for a non-number. */
export function snapValue(c: ChallengeControl, value: unknown): number {
  const v = typeof value === 'number' && Number.isFinite(value) ? value : c.start;
  if (c.choices) {
    return c.choices.reduce((best, x) => (Math.abs(x.value - v) < Math.abs(best - v) ? x.value : best), c.choices[0].value);
  }
  const min = c.min!, max = c.max!, step = c.step!;
  const snapped = min + Math.round((Math.min(max, Math.max(min, v)) - min) / step) * step;
  return Number(Math.min(max, snapped).toPrecision(12));
}

export function startValues(def: ChallengeDef): ControlValues {
  return Object.fromEntries(def.controls.map((c) => [c.id, c.start]));
}

/**
 * The experiment one attempt runs. Values are set at t = 0 and then held by a
 * flat ramp, so a slider touched elsewhere on the page during a live run
 * cannot change what is being judged.
 */
export function buildExperiment(def: ChallengeDef, values: ControlValues): ExperimentDef {
  const set: Record<string, KnobValue> = { ...(def.fixed ?? {}) };
  for (const c of def.controls) for (const k of c.knobs) set[k] = snapValue(c, values[c.id]);
  const held = Object.fromEntries(
    Object.entries(set).flatMap(([k, v]) => (typeof v === 'number' && !knobSpec(k)?.integer ? [[k, [v, v]]] : []))
  ) as Record<string, [number, number]>;
  const steps: ExperimentStep[] = [{ at: 0, set }];
  if (Object.keys(held).length) steps.push({ at: 0, ramp: held, over: def.duration });
  steps.push({ at: def.recordFrom ?? 0, record: [...def.record], ...(def.hz ? { hz: def.hz } : {}) });
  steps.push({ at: def.duration, expect: def.pass });
  return {
    id: `challenge-${def.id}`,
    title: `Challenge: ${def.title}`,
    config: { seed: 42, ...def.config },
    ...(def.dt ? { dt: def.dt } : {}),
    duration: def.duration,
    steps
  };
}

/** `of(key)` over a run's recording (NaN when nothing was recorded). */
export function measure(table: Table, m: { key: string; of: StatKind }): number {
  return reduceWindow(table, m.key, {}, m.of);
}

/** The pass conditions on a table, finished or still filling. `pending`: no sample to judge yet. */
export function liveConditions(def: ChallengeDef, table: Table): (ExpectResult & { pending: boolean })[] {
  return def.pass.map((p) => ({
    ...evaluateExpect(p, table),
    pending: windowColumn(table, p.stat?.key ?? p.ratio!.num).length === 0
  }));
}

/** Judge a finished run. A run that stopped before the end does not pass. */
export function judgeRun(def: ChallengeDef, run: RecordedRun): Verdict {
  const conditions = liveConditions(def, run).map(({ pending: _pending, ...r }) => r);
  const tj = run.columns.indexOf('t');
  const last = run.rows.length && tj >= 0 ? run.rows[run.rows.length - 1][tj] : 0;
  const complete = last >= def.duration - 2 / (def.hz ?? 30) - 0.1;
  const passed = complete && conditions.length > 0 && conditions.every((c) => c.pass);
  const score = passed && def.score ? measure(run, def.score) : null;
  return { passed, conditions, measured: measure(run, def.predict), score: Number.isFinite(score) ? score : null };
}

/** Whether `a` beats a previous best `b`. */
export function isBetterScore(def: ChallengeDef, a: number, b: number | null): boolean {
  if (b === null || !Number.isFinite(b)) return true;
  return def.score?.better === 'lower' ? a < b : a > b;
}

export function formatValue(v: number, d: Display = {}): string {
  if (!Number.isFinite(v)) return '—';
  const n = v * (d.scale ?? 1);
  const text = d.digits === undefined ? String(Number(n.toPrecision(4))) : n.toFixed(d.digits);
  return d.unit ? `${text} ${d.unit}` : text;
}

/** A control's value as the learner reads it. */
export function controlText(c: ChallengeControl, v: number): string {
  return c.choices ? (c.choices.find((x) => x.value === v)?.label ?? String(v)) : formatValue(v, c.display);
}
