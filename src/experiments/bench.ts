/**
 * Headless experiment bench (#224 §3) — the plant half of `LabSession.stepPlant`
 * without a renderer, for the offline runner (worker or Node).
 *
 * One substep runs what a focused live frame runs, in the same order:
 *
 *   1. coupling sources into the focus, physics only (LabSession
 *      `stepOffFocusCouplingSources`), so a coupled value is never frozen;
 *   2. the charge then field bus write the focus device's setpoints;
 *   3. the SEG operator steps (it always does, whatever the focus) — with the
 *      C++ SEG plant when that is the focus;
 *   4. the focus plant: the C++ one (knobs synced like `syncWasmFocusKnobs`,
 *      result written back by the shared `applyModePlantToDevices`), or the
 *      JS fallback — which is every device without a `wasmMode`
 *      (pulse-coil, halbach-viz, drop-tube) and the whole run without WASM.
 *
 * With a `circuit` in the config (#256) the bench also owns a CircuitHost on
 * the sim_core module it was given: stepped per substep after the buses and
 * before the plants, as LabSession steps it; a wired device is circuit-owned
 * (its JS plant skips, a C++ focus plant is not stepped). No module, no
 * circuit: the constructor throws — circuit experiments are WASM-only.
 *
 * Each bench owns its own operator, devices and buses — nothing touches the
 * page's singletons, so a sweep can run many benches side by side.
 *
 * `capture()` / `restore()` speak the §2 `PlantSnapshot` format, so an
 * experiment can start from a saved operating point (`"snapshot"` in its
 * definition) and a bench's state can be handed to the live lab.
 */
import { getHeronLayout } from '../heron-layout';
import '../devices/register-plugins';
import { WASM_MODE_BY_ID } from '../../generated/device-catalog';
import { OPERATOR_STATUS, SEGOperatorState, type SegPlantStepper } from '../seg-operator-state';
import { applyModePlantToDevices, type SessionDeviceMap, type WasmModePlant } from '../session/apply-wasm-plant';
import { createDevicePhysicsState, stepDevicePhysics } from '../renderers/shared/device-physics';
import { ChargeNetwork } from '../renderers/shared/charge-network';
import { FieldNetwork } from '../renderers/shared/field-network';
import type { RunBackend } from '../analysis/run-types';
import type { SegOperatorTelemetry } from '../telemetry/types';
import {
  DEVICE_CATALOG_HASH,
  PLANT_STATE_LAYOUT_HASH,
  PLANT_STATE_VERSION,
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  captureOperatorState,
  cppStateFromKeys,
  loadDeviceState,
  restoreOperatorState,
  saveDeviceState,
  type PlantSnapshot
} from '../session/plant-snapshot';
import { loadPlantState, savePlantState } from '../wasm/plant-state-io';
import type { SEGSimulatorInstance, SimCoreModule } from '../wasm/types';
import { segLayoutIndex, segPolaritySign, type SegPlantState } from '../physics/seg-roller-plant';
import type { PlantView } from './readers';
import { CircuitHost } from '../circuit/host';
import { resolveCircuitConfig } from '../circuit/examples';

const STATUSES = Object.values(OPERATOR_STATUS) as string[];

/** The slice of `SEGSim` a bench drives (one simulator per bench). */
export interface CppPlant {
  setMode(mode: number): void;
  setDrive(drive: number): void;
  step(dt: number, loadTorque: number): unknown;
  /** Step SEG operator state in place (`SEGSim.stepSeg`); false when the binary cannot. */
  stepSeg(physics: SegPlantState, dt: number, drive: number): boolean;
  getModePlant(): unknown;
  setTransformerLeakage(enabled: boolean): void;
  setHallCarrierMetal(metal: boolean): void;
  setHallFieldCoupledT(fieldT: number): boolean;
  setKelvinSeedV(seedV: number): boolean;
  setKelvinCollectionEfficiency?(eff: number): boolean;
  setLorentzFieldT(fieldT: number): void;
  setPeltierLoadW(watts: number): void;
  setPeltierPolarity(sign: number): void;
  setHeronLayout(layout: ReturnType<typeof getHeronLayout>): void;
  /** The C ABI simulator (`SEGSim.raw`), for `plantSave` / `plantLoad`. */
  readonly raw?: SEGSimulatorInstance | null;
}

export class ExperimentBench implements PlantView {
  readonly operator = new SEGOperatorState();
  readonly devices: SessionDeviceMap = {};
  readonly fieldNetwork: FieldNetwork;
  readonly chargeNetwork: ChargeNetwork;
  private readonly enabled: Record<string, boolean>;
  private readonly cppFocus: boolean;
  private seg: SegOperatorTelemetry | null = null;
  /** Set when the loaded binary could not take a coupled knob and JS stepped the focus. */
  private jsFallback = false;
  /** The wired circuit (`config.circuit`), when the experiment carries one. */
  readonly circuit: CircuitHost | null = null;

  constructor(
    readonly focus: string,
    readonly deviceIds: readonly string[],
    config: Record<string, unknown>,
    private readonly cpp: CppPlant | null,
    /** The sim_core module `cpp` lives in, when it is not the loaded global one (Node tests). */
    private readonly cppModule: Pick<SimCoreModule, 'HEAPF32'> | null = null,
    /** The module a `config.circuit` solver is built on (the loaded one in the browser). */
    circuitModule: SimCoreModule | null = null
  ) {
    this.operator.segLayoutIndex = segLayoutIndex(typeof config.layout === 'string' ? config.layout : 'searl');
    this.operator.segPolarity = segPolaritySign(config.segPolarity);
    const heronLayoutId = typeof config.heronLayout === 'string' ? config.heronLayout : undefined;
    for (const id of deviceIds) {
      if (id === 'seg') continue;
      const physicsState = createDevicePhysicsState(id, heronLayoutId ? { heronLayoutId } : {});
      if (id === 'halbach-viz') {
        physicsState.halbachLayout = config.halbachLinear === true ? 'linear' : 'ring';
        physicsState.halbachFieldLines = null;
      }
      this.devices[id] = { id, physicsState };
    }
    this.enabled = Object.fromEntries(deviceIds.map((id) => [id, true]));
    this.fieldNetwork = new FieldNetwork(config.fieldCoupling === true);
    this.chargeNetwork = new ChargeNetwork(config.chargeCoupling === true);
    if (config.circuit != null) {
      const doc = resolveCircuitConfig(config.circuit);
      if (!doc) throw new Error(`config.circuit: no example circuit ${JSON.stringify(config.circuit)}`);
      if (!circuitModule?.CircuitSim) throw new Error('this experiment wires a circuit — it needs sim_core.wasm (the solver is C++ only)');
      const host = new CircuitHost(circuitModule, () => this.devices);
      // The headless clock steps at the experiment's dt; the solver needs no
      // extra calls for a scope here (records sample at the step grid).
      host.scopeHz = 0;
      if (!host.load(doc)) {
        const why = host.message;
        host.dispose();
        throw new Error(`config.circuit: ${why}`);
      }
      this.circuit = host;
    }
    this.cppFocus = !!cpp && WASM_MODE_BY_ID[focus] !== undefined;
    if (this.cppFocus) cpp!.setMode(WASM_MODE_BY_ID[focus]);
    // An experiment is a running plant: START, as the operator would.
    this.operator.start();
  }

  /**
   * Free the circuit solver (a native CircuitSim in the WASM heap, with no
   * finalizer). The bench is unusable after; a sweep makes one per point.
   */
  dispose(): void {
    this.circuit?.dispose();
  }

  get operatorEpoch(): number {
    return this.operator.epoch;
  }

  get backend(): RunBackend {
    if (this.circuit?.owns(this.focus)) return 'wasm';
    if (!this.cppFocus || this.jsFallback) return 'js';
    return this.deviceIds.some((id) => id !== this.focus && id !== 'seg') ? 'mixed' : 'wasm';
  }

  fieldCoupled(deviceId: string): boolean {
    return !!this.fieldNetwork.getLinkForDestination(deviceId)?.active;
  }

  segTelemetry(): SegOperatorTelemetry | null {
    return this.seg;
  }

  /** This bench as a §2 snapshot: every device, the operator, the C++ focus vector. */
  capture(t: number, seed: number | null): PlantSnapshot {
    const mode = WASM_MODE_BY_ID[this.focus];
    const cppValues = this.cppFocus && !this.jsFallback ? savePlantState(this.cpp!.raw ?? null, mode, this.cppModule) : null;
    return {
      format: SNAPSHOT_FORMAT,
      version: SNAPSHOT_VERSION,
      plantStateVersion: PLANT_STATE_VERSION,
      layoutHash: PLANT_STATE_LAYOUT_HASH,
      catalogHash: DEVICE_CATALOG_HASH,
      backend: cppValues ? 'wasm' : 'js',
      focus: this.focus,
      t,
      seed,
      config: {},
      devices: Object.fromEntries(Object.entries(this.devices).flatMap(([id, d]) =>
        d?.physicsState ? [[id, saveDeviceState(id, d.physicsState)]] : [])),
      ...(cppValues ? { wasm: { mode, values: Array.from(cppValues) } } : {}),
      view: this.focus,
      operator: captureOperatorState(this.operator)
    };
  }

  /**
   * Start from a snapshot: every device it carries that this bench steps, the
   * operator (STARTed again if it was idle — an experiment is a running
   * plant), and the C++ focus plant — exactly from the snapshot's vector when
   * it was taken on this mode and layout, else cross-loaded from the device's keys.
   * Returns warnings (a C++ plant that refused the vector keeps its own).
   */
  restore(snap: PlantSnapshot): string[] {
    const warnings: string[] = [];
    for (const [id, values] of Object.entries(snap.devices)) {
      const state = this.devices[id]?.physicsState;
      if (state) loadDeviceState(id, state, values);
    }
    if (snap.operator) restoreOperatorState(this.operator, snap.operator, STATUSES);
    if (!this.operator.isRunning) this.operator.start();
    if (this.cppFocus) {
      const mode = WASM_MODE_BY_ID[this.focus];
      const raw = this.cpp!.raw ?? null;
      // The snapshot's own vector only when this build wrote that layout;
      // otherwise (another layout, or a migrated plant) cross-load its keys.
      const values = snap.wasm?.mode === mode && snap.layoutHash === PLANT_STATE_LAYOUT_HASH
        ? snap.wasm.values
        : cppStateFromKeys(this.focus, snap.devices[this.focus] ?? {}, savePlantState(raw, mode, this.cppModule), {
          time: snap.t,
          drive: this.operator.getDrive()
        });
      if (!values || !loadPlantState(raw, mode, values, PLANT_STATE_LAYOUT_HASH, this.cppModule)) {
        warnings.push(`the C++ ${this.focus} plant refused the snapshot (another build?) — it starts from its own state`);
      }
    }
    return warnings;
  }

  step(dt: number): void {
    const drive = this.operator.getDrive();
    for (const id of this.deviceIds) {
      const state = this.devices[id]?.physicsState;
      if (id !== this.focus && id !== 'seg' && state) stepDevicePhysics(state, dt, drive);
    }
    this.chargeNetwork.update({ devices: this.devices, devicesEnabled: this.enabled });
    this.fieldNetwork.update({ devices: this.devices, devicesEnabled: this.enabled });
    if (this.circuit) {
      this.circuit.stepSubstep(dt, drive);
      // A stopped solver must stop the run: recording on would pass stale
      // values off as a result.
      if (!this.circuit.loaded) throw new Error(`config.circuit: ${this.circuit.message}`);
    }

    // One SEG plant: the C++ one when it is the focus, else the JS one.
    this.operator.step(dt, this.cppFocus && this.focus === 'seg' ? this.stepSegInCpp : undefined);
    const segState = this.devices.seg?.physicsState;
    if (segState) this.operator.mirrorTo(segState);
    const focusState = this.devices[this.focus]?.physicsState;
    let stepJs = !this.cppFocus && this.focus !== 'seg';
    if (this.cppFocus && this.focus !== 'seg' && !this.circuit?.owns(this.focus)) {
      const cpp = this.cpp!;
      const ignored = this.syncKnobs(cpp);
      cpp.setDrive(drive);
      cpp.step(dt, 0);
      if (ignored) {
        stepJs = true;
        this.jsFallback = true;
      } else {
        applyModePlantToDevices(this.focus, this.devices, cpp.getModePlant() as WasmModePlant | null, false);
      }
    }
    if (stepJs && focusState) stepDevicePhysics(focusState, dt, drive);
    this.seg = this.operator.computeTelemetry(dt);
  }

  /** `syncWasmFocusKnobs` for this bench's simulator. True when the binary refused a coupled knob. */
  private syncKnobs(cpp: CppPlant): boolean {
    const phys = this.devices[this.focus]?.physicsState;
    switch (this.focus) {
      case 'transformer':
        cpp.setTransformerLeakage(!!phys?.transformerLeakage);
        return false;
      case 'hall': {
        cpp.setHallCarrierMetal(phys?.hallCarrierType === 'metal');
        const t = phys?.hallFieldCoupledT;
        const wants = typeof t === 'number' && Number.isFinite(t);
        return !cpp.setHallFieldCoupledT(wants ? t : -1) && wants;
      }
      case 'kelvin': {
        const v = phys?.kelvinSeedCoupledV;
        const wants = typeof v === 'number' && Number.isFinite(v);
        const landed = phys?.kelvinCollectionEff;
        cpp.setKelvinCollectionEfficiency?.(typeof landed === 'number' && Number.isFinite(landed) ? landed : -1);
        return !cpp.setKelvinSeedV(wants ? v : -1) && wants;
      }
      case 'lorentz-sled':
        if (phys?.lorentzFieldT != null) cpp.setLorentzFieldT(phys.lorentzFieldT);
        return false;
      case 'peltier':
        cpp.setPeltierLoadW(phys?.peltierLoadW ?? 0);
        cpp.setPeltierPolarity(phys?.peltierPolarity ?? 1);
        return false;
      case 'heron':
        cpp.setHeronLayout(getHeronLayout(phys?.heronLayoutId));
        return false;
      default:
        return false;
    }
  }

  /** `applyWasmPlant`'s SEG stepper, on this bench's simulator. */
  private readonly stepSegInCpp: SegPlantStepper = (physics, dt, drive) => {
    if (this.cpp!.stepSeg(physics, dt, drive)) return;
    this.jsFallback = true;
    stepDevicePhysics(physics, dt, drive);
  };
}
