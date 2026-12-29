/**
 * The C++ focus plant (`?wasmPhysics=1`) has state the device keys do not
 * carry, so the timeline keeps its `plantSave` vector with each keyframe and,
 * on a branch, re-steps the main-thread sim_core from there to the chosen
 * frame (then hands the result to the plant worker when that owns the plant).
 * What is shown while rewound needs none of this: it comes from the log.
 */
import type { LabSession } from '../session/lab-session';
import { devicePhysics, syncWasmFocusKnobs, type SessionDeviceMap } from '../session/apply-wasm-plant';
import { workerLoadPlantState, workerSavePlantState } from '../session/plant-worker-snapshot';
import { createDevicePhysicsState } from '../renderers/shared/device-physics';
import { PLANT_STATE_LAYOUT_HASH, cppStateFromKeys, loadDeviceState, saveDeviceState } from '../session/plant-snapshot';
import { loadPlantState, savePlantState } from '../wasm/plant-state-io';
import { seatSegRollers } from '../physics/seg-roller-plant';
import { segWasm } from '../wasm/seg-physics-bridge';
import { History, replayFrame, type Keyframe, type Segment } from './history';

function inWorker(session: LabSession): Worker | null {
  const stats = session.plantStats;
  return stats.backend === 'worker' && stats.wasmInWorker ? session.plantWorker?.snapshotPort() ?? null : null;
}

/** Store the focus plant's vector on a new keyframe (later, from a worker). */
export function captureCppPlant(session: LabSession, key: Keyframe, mode: number): void {
  const port = inWorker(session);
  if (!port) {
    const values = savePlantState(segWasm.rawSim(), mode);
    if (values) key.cpp = { mode, values };
    return;
  }
  workerSavePlantState(port, mode)
    .then((values) => { if (values) key.cpp = { mode, values }; })
    // No vector on this keyframe: a branch from it cross-loads the device keys.
    .catch((err: unknown) => console.warn('[timeline] worker plant not saved:', err));
}

/** Re-run the C++ focus plant over the logged frames, with the knobs each one had. */
function restepFocus(segment: Segment, count: number, mode: number): void {
  const focus = segment.key.focus;
  const history = new History();
  history.segments = [segment];
  const plants = history.rebuild({ segment: 0, count: 0 });
  for (let i = 0; i < count; i++) {
    const frame = segment.frames[i];
    replayFrame(plants, frame);
    if (frame.cppMode !== mode) continue;
    const devices: SessionDeviceMap = Object.fromEntries(
      [...plants].map(([id, physicsState]) => [id, { id, physicsState }])
    );
    syncWasmFocusKnobs(devices, focus);
    for (const dt of frame.steps) {
      if (dt > 0) segWasm.step(dt, 0, frame.drive);
    }
  }
}

/** The SEG: each frame steps the operator state the frame before it left. */
function restepSeg(segment: Segment, count: number): void {
  const physics = createDevicePhysicsState('seg');
  let before = segment.key.operator;
  for (const frame of segment.frames.slice(0, count)) {
    loadDeviceState('seg', physics, before.physics);
    before = frame.operator;
    physics.magneticFieldStrength = before.magneticFieldStrength;
    physics.segLoadOhm = before.loadResistance;
    const { segLayoutIndex, segPolarity } = before.physics;
    physics.segPolarity = segPolarity;
    if (segLayoutIndex !== physics.segLayoutIndex) seatSegRollers(physics, segLayoutIndex);
    for (const dt of frame.steps) {
      if (dt > 0) segWasm.stepSeg(physics, dt, frame.drive);
    }
  }
}

/** Put the C++ plant where it was after `count` frames of `segment`. */
export function restoreCppPlant(session: LabSession, segment: Segment, count: number): void {
  const focus = segment.key.focus;
  const sim = segWasm.rawSim();
  const port = inWorker(session);
  const mode = segment.key.cpp?.mode ?? segment.frames.find((f) => f.cppMode !== null)?.cppMode ?? null;
  if (!segWasm.enabled || !sim || mode === null || focus !== session.plantFocus()) return;

  segWasm.setMode(focus);
  if (segment.key.cpp && loadPlantState(sim, mode, segment.key.cpp.values, PLANT_STATE_LAYOUT_HASH)) {
    if (focus === 'seg') restepSeg(segment, count);
    else restepFocus(segment, count, mode);
  } else {
    // No vector for this keyframe: the mapped fields, over the plant's own.
    const state = devicePhysics(session.devices[focus]);
    const values = state && cppStateFromKeys(focus, saveDeviceState(focus, state), savePlantState(sim, mode));
    if (values) loadPlantState(sim, mode, values, PLANT_STATE_LAYOUT_HASH);
  }

  const values = port ? savePlantState(sim, mode) : null;
  if (port && values) {
    // Posted before the next batch, and the worker handles messages in order.
    workerLoadPlantState(port, mode, values, PLANT_STATE_LAYOUT_HASH)
      .catch((err: unknown) => console.warn('[timeline] worker plant not restored:', err));
  }
}
