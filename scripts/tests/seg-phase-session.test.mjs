/**
 * The SEG roller phase as session plant state (src/seg-kinematics.ts,
 * LabSession.stepPlants): integrated once, on the simulation clock.
 *
 *  - it advances with the plant's ω and only then; a drive change, a stop or
 *    slow motion never moves it discontinuously
 *  - pause holds it, so the plan view and the 3D view hold the same picture
 *  - a snapshot carries it, a reset keeps it (rollers stop where they stand)
 *
 * The real LabSession over the headless lab (scripts/lib/live-lab.mjs).
 *
 * Usage: node --test scripts/tests/seg-phase-session.test.mjs
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { bootLiveLab } from '../lib/live-lab.mjs';

describe('SEG roller phase on the session clock', () => {
  let lab, X, session, op, k;
  const log = console.log, info = console.info, debug = console.debug;
  after(() => { console.log = log; console.info = info; console.debug = debug; });

  before(async () => {
    lab = await bootLiveLab({
      backend: 'js',
      exports: [
        "export * as kin from './src/seg-kinematics';",
        "export { computeSEGLayout, computeRollerPositionsXZ } from './src/seg-layout';",
        "export { buildAllRollerInstances } from './src/seg-roller-model';"
      ].join('\n')
    });
    ({ X, session } = lab);
    op = X.segOperator;
    k = X.kin;
    session.setMode('seg');
  });

  /** One frame as the render loop runs it: the session clock decides the lab time. */
  const run = (wallDt = 1 / 60) => lab.frame(session.clock.frame(wallDt));

  it('starts at rest: phase 0, and a stopped SEG stays there', () => {
    assert.equal(session.segPhase, 0);
    for (let i = 0; i < 120; i++) run();
    assert.equal(session.segOmega, 0);
    assert.equal(session.segPhase, 0, 'no creep at ω = 0');
  });

  it('advances by segPhaseRate(ω)·dt per frame, through drive changes', () => {
    op.start();
    let worst = 0;
    for (let i = 0; i < 60 * 40; i++) {
      // Knobs a visitor turns: drive steps, a stop and a restart.
      if (i === 600) op.targetDrive = 0.2;
      if (i === 900) op.targetDrive = 1;
      if (i === 1200) op.stop();
      if (i === 1500) op.start();
      const before = session.segPhase;
      const omegaBefore = session.segOmega;
      run();
      const step = session.segPhase - before;
      assert.ok(step >= 0, `frame ${i}: the phase ran backwards`);
      const limit = k.segPhaseRate(Math.max(omegaBefore, session.segOmega)) / 60 * 1.0001 + 1e-12;
      assert.ok(step <= limit, `frame ${i}: phase step ${step} exceeds ω·dt (${limit})`);
      assert.ok(Math.abs(step - k.segPhaseRate(session.segOmega) / 60) < 1e-9, `frame ${i}: step is not rate(ω)·dt`);
      worst = Math.max(worst, step);
    }
    assert.ok(session.segOmega > 0.3, `the SEG is turning (ω = ${session.segOmega})`);
    assert.ok(session.segPhase > 1, `the phase advanced (${session.segPhase})`);
    assert.ok(worst > 0);
  });

  it('pause holds the phase; plan view and 3D positions are the same picture', () => {
    session.clock.setPaused(true);
    const held = session.segPhase;
    for (let i = 0; i < 90; i++) run();
    assert.equal(session.segPhase, held, 'paused frames do not move the rollers');
    for (const preset of ['searl', 'roschin', 'legacy']) {
      const layout = X.computeSEGLayout(preset, 1);
      // What seg-diagram-2d.ts draws and what both renderers draw, from the one phase.
      const plan = X.computeRollerPositionsXZ(k.displaySegPhase(session), layout);
      const mesh = X.buildAllRollerInstances(k.displaySegPhase(session), layout);
      for (let r = 0; r < layout.totalRollers; r++) {
        assert.equal(Math.fround(plan[r * 2]), mesh[r * 12], `${preset} roller ${r}: x`);
        assert.equal(Math.fround(plan[r * 2 + 1]), mesh[r * 12 + 2], `${preset} roller ${r}: z`);
      }
    }
    session.clock.setPaused(false);
    run();
    assert.ok(session.segPhase > held, 'and it carries on from where it stood');
  });

  it('slow motion slows the rollers with everything else', () => {
    const rate = (frames) => {
      const from = session.segPhase;
      for (let i = 0; i < frames; i++) run();
      return (session.segPhase - from) / frames;
    };
    for (let i = 0; i < 600; i++) run();
    const full = rate(60);
    session.clock.setRate(0.25);
    assert.equal(session.clock.rate, 0.25);
    const slow = rate(60);
    session.clock.setRate(1);
    assert.ok(Math.abs(slow / full - 0.25) < 0.05, `¼ speed moved the phase at ${(slow / full).toFixed(3)} of full rate`);
  });

  it('a snapshot carries the phase; restoring it puts every roller back', async () => {
    const snap = await X.captureLabSnapshot();
    const at = session.segPhase;
    assert.equal(snap.operator.physics.segPhase, at, 'the phase is in the operator plant state');
    for (let i = 0; i < 300; i++) run();
    assert.ok(session.segPhase > at);
    assert.ok(await X.restoreLabSnapshot(snap));
    assert.equal(session.segPhase, at, 'restored');
  });

  it('a snapshot from before this field existed loads with the rollers at rest', async () => {
    const snap = await X.captureLabSnapshot();
    delete snap.operator.physics.segPhase;
    assert.ok(await X.restoreLabSnapshot(JSON.parse(JSON.stringify(snap))));
    assert.ok(Number.isFinite(session.segPhase), `phase is ${session.segPhase}`);
  });

  it('reset and E-stop leave the rollers where they stand', () => {
    for (let i = 0; i < 120; i++) run();
    const at = session.segPhase;
    assert.ok(at > 0);
    op.estop();
    run();
    assert.equal(session.segPhase, at, 'E-stop: ω = 0, phase held');
    op.clearEstop();
    op.reset();
    assert.equal(session.segPhase, at, 'reset keeps the phase');
    run();
    assert.equal(session.segPhase, at);
  });
});
