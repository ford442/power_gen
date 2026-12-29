/**
 * timeline-wasm — rewind and branch when the C++ plant owns the focus bench
 * (`?wasmPhysics=1`, docs/TIMELINE.md). The C++ plant keeps state the device
 * keys do not carry, so a branch re-steps sim_core from the keyframe's
 * `plantSave` vector: running again must reproduce both the lab and that
 * vector bit for bit.
 *
 * Its own file: one live lab per process (module singletons).
 *
 * Usage: npm run test:timeline
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { bootLiveLab } from '../lib/live-lab.mjs';

const frameDt = (i) => [1 / 60, 1 / 75, 1 / 50, 1 / 144][i % 4];

describe('rewind and branch on the C++ plant', () => {
  let lab, X, session, timeline;

  before(async () => {
    lab = await bootLiveLab({
      backend: 'wasm',
      exports: `
        export { Timeline } from './src/timeline/timeline';
        export { packDeviceState, captureOperatorState, DEVICE_STATE_LAYOUT } from './src/session/plant-snapshot';
        export { savePlantState } from './src/wasm/plant-state-io';
      `
    });
    ({ X, session } = lab);
    timeline = new X.Timeline(session);
    timeline.attach();
  });

  after(() => timeline?.detach());

  // Core plants the C++ side owns outright, and SEG with its roller state.
  for (const focus of ['seg', 'heron', 'kelvin', 'peltier']) {
    it(`${focus}: runs again from a past moment bit-identically`, () => {
      assert.ok(X.segWasm.enabled);
      timeline.reset();
      session.clock.setPaused(false);
      session.setMode(focus);
      X.segOperator.reset();
      X.segOperator.start();
      const mode = X.DEVICE_STATE_LAYOUT[focus].wasmMode;
      const run = (i) => lab.frame(session.clock.frame(frameDt(i)));
      const state = () => ({
        plant: Array.from(X.packDeviceState(focus, session.devices[focus].physicsState)),
        operator: X.captureOperatorState(X.segOperator),
        cpp: Array.from(X.savePlantState(X.segWasm.rawSim(), mode) ?? [])
      });

      const FRAMES = 420;
      const FROM = 190; // not on a keyframe
      let fromT, atFrom, atEnd;
      for (let i = 0; i < FRAMES; i++) {
        run(i);
        if (i === FROM) { fromT = timeline.status().end; atFrom = state(); }
      }
      atEnd = state();
      assert.ok(atEnd.cpp.length > 2, 'the C++ plant has a state vector');

      // Looking at the past and coming back leaves sim_core where it was.
      assert.ok(timeline.seek(fromT));
      for (let i = 0; i < 5; i++) run(i);
      timeline.backToLatest();
      assert.deepStrictEqual(state(), atEnd, 'back to latest');

      assert.ok(timeline.seek(fromT));
      for (let i = 0; i < 5; i++) run(i);
      assert.deepStrictEqual(state().plant, atFrom.plant, 'shown from the log, over idle frames');
      assert.deepStrictEqual(state().operator, atFrom.operator);
      timeline.resume();
      assert.deepStrictEqual(state().cpp, atFrom.cpp, 'sim_core re-stepped to the branch point');
      for (let i = FROM + 1; i < FRAMES; i++) run(i);
      assert.deepStrictEqual(state(), atEnd);
    });
  }

  it('seg: a new layout and ring polarity inside the replayed stretch are replayed too', () => {
    timeline.reset();
    session.clock.setPaused(false);
    session.setMode('seg');
    X.segOperator.reset();
    X.segOperator.start();
    const mode = X.DEVICE_STATE_LAYOUT.seg.wasmMode;
    const run = (i) => lab.frame(session.clock.frame(frameDt(i)));
    const state = () => ({
      operator: X.captureOperatorState(X.segOperator),
      cpp: Array.from(X.savePlantState(X.segWasm.rawSim(), mode))
    });
    let fromT, atFrom;
    try {
      for (let i = 0; i < 300; i++) {
        if (i === 200) session.segLayoutPreset = 'roschin';
        if (i === 210) X.segOperator.segPolarity = -1;
        run(i);
        if (i === 220) { fromT = timeline.status().end; atFrom = state(); }
      }
      const atEnd = state();
      assert.equal(atEnd.operator.physics.segLayoutIndex, 1);
      assert.ok(timeline.seek(fromT));
      timeline.resume();
      assert.deepStrictEqual(state(), atFrom);
      for (let i = 221; i < 300; i++) run(i);
      assert.deepStrictEqual(state(), atEnd);
    } finally {
      session.segLayoutPreset = 'searl';
      X.segOperator.segPolarity = 1;
    }
  });
});
