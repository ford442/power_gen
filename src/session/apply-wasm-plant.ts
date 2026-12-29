/**
 * Shared WASM plant apply — one path for WebGPU, WebGL2 and the plant worker.
 * What is particular to a bench is its row in wasm-plant-hooks.ts.
 */
import { segOperator, type SegPlantStepper } from '../seg-operator-state';
import { segWasm } from '../wasm/seg-physics-bridge';
import {
  stepDevicePhysics,
  stepDevicePhysicsBatch,
  type DevicePhysicsState,
  type StepDevicePhysicsOpts
} from '../renderers/shared/device-physics';
import { WASM_PLANT_HOOKS } from './wasm-plant-hooks';
import { DEVICE_CATALOG, WASM_DEVICE_IDS } from '../../generated/device-catalog';

/** Every device with a `wasmMode` in physics/devices.json (ADR-0008). */
export const WASM_PLANT_MODES = WASM_DEVICE_IDS;

export type WasmPlantMode = (typeof WASM_PLANT_MODES)[number];

/**
 * Core wasm plants (excluding `seg`, handled separately via segOperator)
 * always own JS device physics once their focus is active. Quanta wasm
 * plants only take over once the C++ plant reports it stepped this mode
 * (`_wasmPlantActive`) — derived from `category`, not hand-listed.
 */
const CORE_WASM_OWNED_IDS = new Set<string>(
  DEVICE_CATALOG.filter((d) => d.category === 'core' && d.wasmMode != null && d.id !== 'seg').map((d) => d.id)
);
const QUANTA_WASM_OWNED_IDS = new Set<string>(
  DEVICE_CATALOG.filter((d) => d.category === 'quanta' && d.wasmMode != null).map((d) => d.id)
);

/** Plant-facing device shell (GPU DeviceInstance or WebGL2DeviceState). */
export interface SessionDevice {
  id?: string;
  physicsState?: DevicePhysicsState;
  physics?: DevicePhysicsState;
  batteryCharge?: number;
  energyLevel?: number;
  resetForModeEntry?: () => void;
  scaledParticleCount?: number;
  particleCount?: number;
}

export type SessionDeviceMap = Record<string, SessionDevice>;

export interface WasmModePlant {
  mode?: string;
  meanOmega?: number;
  omega?: number;
  head?: number;
  vExit?: number;
  flowLmin?: number;
  pressureKPa?: number;
  voltage?: number;
  voltageN?: number;
  E?: number;
  sparkTimer?: number;
  /** Kelvin: the share of the drops' charge the plant was charged with (1 = all). */
  landedShare?: number;
  battery?: number;
  hotK?: number;
  coldK?: number;
  deltaT?: number;
  current?: number;
  powerW?: number;
  cop?: number;
  /** Peltier: heat pumped out of the cold plate / delivered to the hot plate, W. */
  qcW?: number;
  qhW?: number;
  /** Peltier: cold block and heat sink temperatures, K (the profile's two ends). */
  blockK?: number;
  sinkK?: number;
  energyLevel?: number;
  flowU?: number;
  bFieldT?: number;
  hartmann?: number;
  gap?: number;
  gapVel?: number;
  gapMm?: number;
  fieldT?: number;
  liftN?: number;
  rpm?: number;
  angle?: number;
  emfV?: number;
  currentA?: number;
  i1?: number;
  i2?: number;
  v1?: number;
  v2?: number;
  k?: number;
  fluxN?: number;
  beltMps?: number;
  chargeC?: number;
  sparkHz?: number;
  coeff?: number;
  sledVms?: number;
  forceN?: number;
  positionM?: number;
  ringHeightM?: number;
  ringCurrentA?: number;
  ringPrimaryIA?: number;
  ringForceN?: number;
  ringCouplingK?: number;
}

/**
 * Focus plants whose loaded `sim_core.wasm` refused a knob in use — a coupled
 * Hall field (ADR-0011) or Kelvin seed (ADR-0013). The JS plant keeps them.
 */
const _refusedByWasm = new Set<string>();
const _warnedRefused = new Set<string>();

export function devicePhysics(device: SessionDevice | undefined | null): DevicePhysicsState | null {
  return device?.physicsState ?? device?.physics ?? null;
}

export function isWasmPlantMode(id: string): id is WasmPlantMode {
  return (WASM_PLANT_MODES as readonly string[]).includes(id);
}

/**
 * Skip JS `stepDevicePhysics` when the C++ plant already owns this focus device.
 */
export function wasmOwnsJsDevicePhysics(
  deviceId: string,
  focus: string,
  useWasm: boolean,
  physics: { _wasmPlantActive?: boolean } | null | undefined
): boolean {
  if (!useWasm || deviceId !== focus) return false;
  // A binary that cannot take a knob in use leaves the bench to the JS plant,
  // which does honor it (see syncWasmFocusKnobs).
  if (_refusedByWasm.has(deviceId)) return false;
  if (CORE_WASM_OWNED_IDS.has(deviceId)) return true;
  return QUANTA_WASM_OWNED_IDS.has(deviceId) && !!physics?._wasmPlantActive;
}

/**
 * One frame of a non-SEG device's JS plant, as the WebGL2 loop runs it (and
 * the headless live-experiment test, scripts/tests/experiments-live.test.mjs): skip
 * it while the C++ focus plant or a replay owns the state, else step it over
 * the frame's `LabSession.plantBatch` — the session's substeps and drive, so
 * it shares the operator's clock. Clears the C++ plant's per-frame flag.
 */
export function stepJsDevicePlant(
  deviceId: string,
  physics: DevicePhysicsState & { _wasmPlantActive?: boolean },
  focus: string,
  batch: { simSteps: readonly number[]; drive: number; useWasm: boolean; replayLocked: boolean },
  opts: StepDevicePhysicsOpts = {}
): void {
  if (!wasmOwnsJsDevicePhysics(deviceId, focus, batch.useWasm, physics) && !batch.replayLocked) {
    stepDevicePhysicsBatch(physics, batch.simSteps, batch.drive, opts);
  }
  if (physics._wasmPlantActive) physics._wasmPlantActive = false;
}

/** Whether the last `syncWasmFocusKnobs` left this focus to the JS plant. */
export function focusRefusedByWasm(focus: string): boolean {
  return _refusedByWasm.has(focus);
}

/**
 * Main thread: adopt the plant worker's verdict. The worker's module state
 * does not exist here, and `wasmOwnsJsDevicePhysics` reads this one to decide
 * whether the JS plant still steps.
 */
export function reportFocusRefused(focus: string, refused: boolean): void {
  _refusedByWasm.clear();
  if (refused) _refusedByWasm.add(focus);
}

/**
 * The C++ SEG plant as the operator's stepper: it steps the operator's own
 * state, so an E-stop, a rig's ω, a restored snapshot or a rewind reaches it
 * on the next step. A binary without that entry leaves the step to the JS plant.
 */
export const stepSegInWasm: SegPlantStepper = (physics, dt, drive) => {
  if (!segWasm.stepSeg(physics, dt, drive)) stepDevicePhysics(physics, dt, drive);
};

/**
 * Write a non-SEG C++ mode plant into the session devices. The in-loop path
 * reads the plant straight from `segWasm`; the plant worker decodes it from
 * its packed snapshot and passes the worker's own verdict on the knobs.
 */
export function applyModePlantToDevices(
  focus: string,
  devices: SessionDeviceMap,
  plant: WasmModePlant | null,
  refused = _refusedByWasm.has(focus)
): void {
  const hooks = WASM_PLANT_HOOKS[focus];
  const device = devices[focus];
  if (!plant || !hooks || !device) return;
  const state = devicePhysics(device);
  // Wired into the Circuit Lab: the circuit host owns this bench's state.
  if (state?._circuitOwned) return;
  // A Quanta plant reports which mode it stepped; ignore a frame from another.
  if (QUANTA_WASM_OWNED_IDS.has(focus) && plant.mode !== focus) return;

  // A binary too old for a coupled knob would report its own value while the
  // panel names the coupled source — a visible lie. Leave the frame to the JS
  // plant, which does honor the setpoint. Clear the ownership flag on the way
  // out rather than relying on a backend to clear it later: WebGL2 clears it
  // for every unculled device, WebGPU only when WASM actually owned the step,
  // so a stale `true` would cost the JS fallback its first frame.
  if (refused) {
    if (state) state._wasmPlantActive = false;
    return;
  }
  if (!state) return;
  hooks.write(state, plant, device);
  state._wasmPlantActive = true;
}

export function syncWasmFocusKnobs(devices: SessionDeviceMap, focus: string): void {
  if (isWasmPlantMode(focus)) {
    segWasm.setMode(focus);
  }
  const hooks = WASM_PLANT_HOOKS[focus];
  const accepted = hooks?.syncKnobs?.(devicePhysics(devices[focus])) ?? true;
  reportFocusRefused(focus, !accepted);
  if (!accepted && hooks?.refusedWarning && !_warnedRefused.has(focus)) {
    _warnedRefused.add(focus);
    console.warn(
      `[LabSession] ${hooks.refusedWarning} `
      + 'Rebuild the WASM artefact (npm run wasm:build) to run the C++ plant coupled.'
    );
  }
}

/**
 * Operator substeps + the C++ plant. In SEG focus the C++ plant *is* the
 * operator's plant; for any other bench the SEG steps in JS and the C++ focus
 * plant is written back into its session device.
 */
export function applyWasmPlant(opts: {
  devices: SessionDeviceMap;
  focus: string;
  simSteps: number[];
  drive: number;
}): void {
  const { devices, focus, simSteps, drive } = opts;
  const segFocus = focus === 'seg' || focus === 'overview';
  syncWasmFocusKnobs(devices, segFocus ? 'seg' : focus);
  for (const subDt of simSteps) {
    if (subDt <= 0) continue;
    if (segFocus) {
      segOperator.step(subDt, stepSegInWasm);
      continue;
    }
    segOperator.step(subDt);
    segWasm.step(subDt, 0, drive);
    applyModePlantToDevices(focus, devices, segWasm.getModePlant() as WasmModePlant | null);
  }
}
