/**
 * timeline — pause, step, rewind and branch (docs/TIMELINE.md) on a real
 * headless LabSession (scripts/lib/live-lab.mjs, JS plants).
 *
 *   1. Every bench runs for 12 s, with uneven frame times, fixed substeps and
 *      knobs turned along the way, while the timeline records.
 *   2. Rewinding shows each past state bit-identically (keyframe + re-run of
 *      the logged plant steps, not a copy of the state).
 *   3. Running again from a past moment with the same frame times and knobs
 *      reproduces the original run bit-identically.
 *   4. A knob changed after rewinding diverges, and the replaced trace is in
 *      the analysis run store as the ghost.
 *   5. Pause holds every plant; a step is exactly 1/60 s of lab time.
 *   6. Rewind is refused while a hardware twin or an experiment owns the lab.
 *   7. A live experiment paused and stepped mid-run records the same samples
 *      as one left alone.
 *   8. A recorder that throws detaches itself; the lab keeps stepping.
 *
 * Usage: npm run test:timeline
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { bootLiveLab, REF_DIR } from '../lib/live-lab.mjs';

/** Uneven frame times, as a busy display gives them. */
const frameDt = (i) => [1 / 60, 1 / 75, 1 / 50, 1 / 144][i % 4];

describe('pause, rewind and branch', () => {
  let lab, X, session, timeline, op;

  before(async () => {
    lab = await bootLiveLab({
      backend: 'js',
      exports: `
        export { Timeline } from './src/timeline/timeline';
        export { packDeviceState, captureOperatorState, DEVICE_STATE_LAYOUT } from './src/session/plant-snapshot';
        export { listRuns, getRun } from './src/analysis/run-store';
      `
    });
    ({ X, session } = lab);
    op = X.segOperator;
    timeline = new X.Timeline(session);
    timeline.attach();
  });

  after(async () => {
    timeline?.detach();
    if (session?.hardwareBridge.isConnected) await session.hardwareBridge.disconnect();
  });

  /** Every plant and the operator, as numbers. */
  function state() {
    const plants = {};
    for (const [id, device] of Object.entries(session.devices)) {
      if (X.DEVICE_STATE_LAYOUT[id]) plants[id] = Array.from(X.packDeviceState(id, device.physicsState));
    }
    return { plants, operator: X.captureOperatorState(op), sim: X.telemetryHub.getSimTimeS() };
  }

  /** `assert.deepEqual` compares with Object.is under strict mode: bit-identical. */
  function assertSame(actual, expected, what) {
    for (const [id, values] of Object.entries(expected.plants)) {
      assert.deepStrictEqual(actual.plants[id], values, `${what}: ${id}`);
    }
    assert.deepStrictEqual(actual.operator, expected.operator, `${what}: operator`);
    assert.equal(actual.sim, expected.sim, `${what}: session clock`);
  }

  /** The knobs the recorded run turns, by frame number. */
  function knobs(i) {
    if (i === 90) op.targetDrive = 0.9;
    if (i === 200) session.fieldNetwork.setCouplingEnabled(true);
    if (i === 330) op.magneticFieldStrength = 0.8;
    if (i === 410) session.devices.peltier.physicsState.peltierLoadW = 3;
    if (i === 520) session.devices['lorentz-sled'].physicsState.lorentzFieldT = 0.7;
    if (i === 600) op.loadResistance = 40;
  }

  const FRAMES = 800;
  /** frame number → { t: timeline time, state } */
  const marks = new Map();
  const MARKED = [30, 61, 199, 345, 400, 555, 640, FRAMES - 1];

  /** One frame as the render loop runs it: the session clock decides the lab time. */
  const run = (wallDt) => lab.frame(session.clock.frame(wallDt));

  it('records a 12 s run of every bench', () => {
    session.setMode('overview');
    op.start();
    for (let i = 0; i < FRAMES; i++) {
      knobs(i);
      run(frameDt(i));
      if (MARKED.includes(i)) marks.set(i, { t: timeline.status().end, state: state() });
    }
    const status = timeline.status();
    assert.equal(status.start, timeline.history.segments[0].key.t);
    assert.ok(status.end > 11 && status.end < 14, `recorded ${status.end.toFixed(2)} s`);
    assert.ok(timeline.history.segments.length >= 11, 'a keyframe about every second');
    // The log replays plant steps rather than storing every plant each frame.
    const frames = timeline.history.segments.flatMap((s) => s.frames);
    const stepped = frames.reduce((n, f) => n + f.ops.filter((o) => typeof o === 'string').length, 0);
    assert.ok(stepped > frames.length * 5, `${stepped} plant steps logged over ${frames.length} frames`);
  });

  it('shows every past moment bit-identically', () => {
    for (const [i, mark] of [...marks].reverse()) {
      assert.ok(timeline.seek(mark.t), `seek ${mark.t}`);
      assert.equal(timeline.status().at, mark.t);
      assertSame(state(), mark.state, `frame ${i} (t = ${mark.t.toFixed(3)} s)`);
    }
    assert.equal(session.clock.paused, true, 'rewinding pauses');
    timeline.backToLatest();
    assert.equal(timeline.status().at, null);
    assertSame(state(), marks.get(FRAMES - 1).state, 'back to latest');
  });

  it('steps forward through the record while rewound', () => {
    timeline.seek(marks.get(345).t);
    const before = timeline.status().at;
    timeline.stepForward();
    assert.ok(timeline.status().at > before && timeline.status().at - before < 0.03);
    timeline.backToLatest();
  });

  it('runs again from a past moment exactly as it did the first time', () => {
    const from = 345;
    assert.ok(timeline.seek(marks.get(from).t));
    // Held frames while rewound change nothing.
    for (let i = 0; i < 10; i++) run(1 / 60);
    assertSame(state(), marks.get(from).state, 'held while rewound');
    // The knobs as they stood there: the plants carry their own, so only the
    // bus switch (not plant state) has to be as it was.
    timeline.resume();
    for (let i = from + 1; i < FRAMES; i++) {
      knobs(i);
      run(frameDt(i));
      if (marks.has(i)) assertSame(state(), marks.get(i).state, `replayed frame ${i}`);
    }
    assert.ok(Math.abs(timeline.status().end - marks.get(FRAMES - 1).t) < 1e-9);
  });

  it('a knob changed after rewinding diverges, with the old trace kept as a ghost', () => {
    session.setMode('heron');
    for (let i = 0; i < 300; i++) run(1 / 60);
    const branchAt = timeline.status().end - 2;
    const originalHead = session.devices.heron.physicsState.heronHead;
    assert.ok(timeline.seek(branchAt));
    op.stop(); // the change made while rewound: no pumping from here
    timeline.resume();
    for (let i = 0; i < 120; i++) run(1 / 60);
    assert.notEqual(session.devices.heron.physicsState.heronHead, originalHead);
    assert.ok(timeline.status().end < branchAt + 2.1, 'the old future is gone');

    const compare = timeline.status().compare;
    assert.ok(compare, 'a comparison is offered');
    const [branch, previous] = compare.map((id) => X.getRun(id));
    assert.ok(branch && previous);
    assert.deepEqual(branch.columns, previous.columns);
    assert.equal(branch.columns[0], 't');
    assert.ok(branch.columns.includes('heronHead'));
    assert.ok(previous.rows.at(-1)[0] > 1.5, 'the previous run reaches past the branch point');
    assert.ok(branch.rows.at(-1)[0] > 1.5, 'the branch keeps growing');
    const col = branch.columns.indexOf('heronHead');
    const at = (run, t) => run.rows.find((r) => r[0] === t)?.[col];
    assert.equal(at(branch, -1), at(previous, -1), 'shared history before the branch');
    assert.notEqual(at(branch, 1.5), at(previous, 1.5), 'different after it');
    op.start();
  });

  it('pause holds every plant, and a step is one 1/60 s plant step', () => {
    session.setMode('overview');
    for (let i = 0; i < 30; i++) run(1 / 60);
    session.clock.setPaused(true);
    run(1 / 60); // the pause frame itself
    const held = state();
    for (let i = 0; i < 120; i++) run(1 / 60);
    assertSame(state(), held, 'paused');

    session.clock.step();
    run(1 / 60);
    assert.ok(Math.abs(X.telemetryHub.getSimTimeS() - held.sim - 1 / 60) < 1e-12);
    assert.deepEqual(session.plantBatch.simSteps, [1 / 60]);
    const stepped = state();
    assert.notDeepEqual(stepped.plants.heron, held.plants.heron);
    run(1 / 60);
    assertSame(state(), stepped, 'held again after the step');

    session.clock.setRate(0.1);
    session.clock.setPaused(false);
    const t0 = X.telemetryHub.getSimTimeS();
    for (let i = 0; i < 60; i++) run(1 / 60);
    assert.ok(Math.abs(X.telemetryHub.getSimTimeS() - t0 - 0.1) < 1e-9, '0.1× slow motion');
    session.clock.setRate(1);
  });

  it('a paused and stepped live experiment samples exactly what an uninterrupted one does', async () => {
    const def = JSON.parse(readFileSync(join(REF_DIR, 'heron-torricelli.experiment.json'), 'utf8'));
    /** Drive the live runner; `interrupt(i)` may work the transport before frame i. */
    async function experiment(interrupt) {
      let outcome, failure;
      X.runExperimentDetailed(def, { runner: 'live', wasm: false, store: false })
        .then((v) => { outcome = v; }, (e) => { failure = e; });
      let frames = 0;
      let held = 0;
      while (!outcome && !failure) {
        for (let i = 0; i < 4; i++) await Promise.resolve();
        await new Promise((r) => setImmediate(r));
        if (!session.experimentClock) continue;
        interrupt?.(frames);
        run(1 / 60);
        if (session.plantBatch.held) held++;
        assert.ok(++frames < 50_000, 'the experiment finishes');
      }
      if (failure) throw failure;
      return { run: outcome.run, frames, held };
    }

    const plain = await experiment();
    const paused = await experiment((i) => {
      if (i === 40) session.clock.setPaused(true);
      if (i === 90 || i === 91) session.clock.step();
      if (i === 160) session.clock.setPaused(false);
      if (i === 200) {
        session.clock.setPaused(true);
        assert.equal(timeline.seek(0), false, 'no rewind under an experiment');
      }
      if (i === 230) session.clock.setPaused(false);
    });
    assert.ok(paused.held > 140, `${paused.held} frames held`);
    assert.ok(plain.run.rows.length > 10);
    assert.deepStrictEqual(paused.run.rows, plain.run.rows);
    assert.deepStrictEqual(paused.run.expects, plain.run.expects);
    assert.ok(paused.run.expects.every((e) => e.pass));
  });

  it('refuses to rewind while an experiment or a hardware twin owns the lab', async () => {
    const end = timeline.status().end;
    session.experimentClock = { beforeStep: () => null, afterPublish: () => {} };
    assert.equal(timeline.seek(end - 1), false);
    assert.match(timeline.status().blocked, /experiment/);
    session.experimentClock = null;

    assert.equal(timeline.seek(end - 1), true);
    await session.hardwareBridge.connectMock();
    assert.match(timeline.status().blocked, /hardware twin/);
    assert.equal(timeline.seek(end - 2), false);
    run(1 / 60);
    assert.equal(timeline.status().at, null, 'connecting a rig returns to the latest state');
    await session.hardwareBridge.disconnect();
    assert.equal(timeline.status().blocked, null);
  });

  it('stops recording, and leaves the lab running, if the recorder throws', (t) => {
    const reported = t.mock.method(console, 'error', () => {});
    const boom = () => { throw new Error('recorder broke'); };
    t.mock.method(timeline.history, 'push', boom);
    t.mock.method(timeline.history, 'open', boom);
    session.clock.setPaused(false);
    const before = session.devices.heron.physicsState;
    const phase = X.packDeviceState('heron', before);
    assert.doesNotThrow(() => { for (let i = 0; i < 30; i++) run(1 / 60); });
    assert.equal(session.timeline, null);
    assert.notDeepStrictEqual(X.packDeviceState('heron', before), phase, 'the plants carried on');
    assert.match(timeline.status().blocked, /stopped/);
    assert.equal(reported.mock.calls.length, 1, 'reported once, not every frame');
  });
});
