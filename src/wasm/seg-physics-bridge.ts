// =============================================================
// seg-physics-bridge.ts  –  Drop-in bridge for C++ WASM physics
//
// Enable: ?wasmPhysics=1  or  localStorage useWasmPhysics=true
// =============================================================

import {
  SEGSim,
  type SEGBenchmarkResult,
  type JsVsWasmBenchmark,
  type SEGNetworkEdgeInput,
  type SEGNetworkSummary,
  type SEGNetworkUpdateInput,
  type SEGDevicePower,
  type SEGStepResult
} from './sim';
import type { SEGSimulatorInstance } from './types';
import { wasmModeForDevice } from '../../generated/device-catalog';
import { labConfig, persistLabConfig } from '../config/lab-config';
import type { SegPlantState } from '../physics/seg-roller-plant';

let _instance: SEGSim | null = null;
let _enabled = false;
/** Last zero-copy roller view used as a live metric */
let _lastRollerMeanOmega = 0;
/**
 * Plant worker (LabSession): the C++ plant that actually steps lives in the
 * worker's own sim_core instance, so this main-thread instance goes stale.
 * The host publishes the worker's last mode plant here and `getMode()` /
 * `getModePlant()` report it instead. Null whenever the plant steps in-loop.
 */
let _remotePlant: { mode?: string } | null = null;

/**
 * `?wasmPhysics=1` / `?wasm=1`, a share link, or the remembered choice. Absent
 * or blocked storage means "not opted in" (LabConfig never throws on it).
 */
function isWasmEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return labConfig().wasmPhysics;
}

export interface SegWasmStepResult extends SEGStepResult {
  wasm: boolean;
  meanOmega?: number;
}

export interface SegWasmBridge {
  readonly available: boolean;
  readonly enabled: boolean;
  readonly lastRollerMeanOmega: number;
  /** Plant worker: publish the zero-copy metric its own sim_core instance computed. */
  reportRollerMeanOmega(meanOmega: number): void;
  /** Plant worker: publish (or clear, with null) the mode plant it last stepped. */
  reportRemotePlant(plant: { mode?: string } | null): void;

  init(): Promise<SEGSim | null>;
  dispose(): void;
  setEnabled(enabled: boolean): void;
  getVersion(): Promise<string>;

  step(dt: number, loadTorque?: number, drive?: number): SegWasmStepResult | SEGStepResult;
  /** Step `physics` with the C++ SEG plant, in place; false when it is off or has no such entry. */
  stepSeg(physics: SegPlantState, dt: number, drive: number): boolean;
  getRollerState(loadTorque?: number): Promise<SegWasmStepResult | SEGStepResult>;
  runBenchmark(steps?: number, loadTorque?: number): Promise<SEGBenchmarkResult>;
  runJsVsWasmBenchmark(steps?: number): Promise<JsVsWasmBenchmark>;

  setRingLoadTorque(ring: number, torque: number): void;
  setRingLoadTorques(t0: number, t1: number, t2: number): void;
  stepWithPerRingTorques(dt?: number): Promise<SegWasmStepResult | SEGStepResult>;

  setMode(deviceId: string): void;
  getMode(): number;
  setDrive(drive: number): void;
  setTransformerLeakage(enabled: boolean): void;
  setHallCarrierMetal(metal: boolean): void;
  setHallFieldCoupledT(fieldT: number): boolean;
  setKelvinSeedV(seedV: number): boolean;
  /** Kelvin: what lands in the collectors, 0..1; negative = not measured (see SEGSim). */
  setKelvinCollectionEfficiency(eff: number): boolean;
  setLorentzFieldT(fieldT: number): void;
  setPeltierLoadW(watts: number): void;
  setPeltierPolarity(sign: number): void;
  /** The active Heron layout preset's hydraulics (see SEGSim.setHeronLayout). */
  setHeronLayout(layout: Parameters<SEGSim['setHeronLayout']>[0]): void;
  getModePlant(): unknown;
  /** This thread's C ABI simulator (null before init / without WASM) — see SEGSim.raw. */
  rawSim(): SEGSimulatorInstance | null;

  getParticles(maxCount?: number): unknown[];
  getParticleFloatView(): Float32Array | null;
  getRollerStateFloatView(): Float32Array | null;
  meanParticleRadius(sample?: number): number;
  seedParticles(count: number): void;
  stepParticles(dt: number): void;

  setNetworkEdges(edges: SEGNetworkEdgeInput[] | null | undefined): void;
  updateEnergyNetwork(opts: {
    couplingEnabled?: boolean;
    segPowerW?: number;
    segEfficiencyPct?: number;
    energyByDevice?: Record<string, number>;
    enabledByDevice?: Record<string, boolean>;
  }): SEGNetworkSummary;
  getNetworkSummary(): SEGNetworkSummary;
  getNetworkEdgeAllocatedW(edgeIndex: number): number;
  getNetworkDevicePower(deviceId: string): SEGDevicePower;
}

const idleStep = (): SegWasmStepResult => ({
  omega: 0,
  rpm: 0,
  powerW: 0,
  energyDensityJm3: 0,
  simTimeS: 0,
  wasm: false
});

export const segWasm: SegWasmBridge = {
  get available() {
    return _instance?.wasmAvailable ?? false;
  },

  get enabled() {
    return _enabled && this.available;
  },

  /** Live metric from zero-copy roller buffer (mean |ω|) */
  get lastRollerMeanOmega() {
    return _lastRollerMeanOmega;
  },

  reportRollerMeanOmega(meanOmega: number) {
    if (Number.isFinite(meanOmega)) _lastRollerMeanOmega = meanOmega;
  },

  reportRemotePlant(plant: { mode?: string } | null) {
    _remotePlant = plant;
  },

  async init() {
    if (_instance) return _instance;
    _enabled = isWasmEnabled();
    try {
      _instance = await SEGSim.create();
      if (_instance.wasmAvailable) {
        console.log('[seg-physics-bridge] C++ WASM physics ready (v1.1 multi-mode + zero-copy)');
      } else {
        console.log('[seg-physics-bridge] WASM not built — using JS fallback');
      }
    } catch (err) {
      console.warn('[seg-physics-bridge] Failed to load SEGSim WASM:', err);
      _instance = null;
    }
    return _instance;
  },

  /**
   * Step plant for current mode. Uses setDrive + step.
   * Updates zero-copy roller metric when in SEG mode.
   */
  step(dt: number, loadTorque = 0, drive = 0.5) {
    if (!this.enabled || !_instance) {
      return idleStep();
    }
    _instance.setDrive?.(drive);
    const res = _instance.step(dt, loadTorque);
    _lastRollerMeanOmega = _instance.meanRollerOmega();
    return { ...res, wasm: true, meanOmega: _lastRollerMeanOmega };
  },

  stepSeg(physics: SegPlantState, dt: number, drive: number) {
    if (!this.enabled || !_instance?.stepSeg(physics, dt, drive)) return false;
    _lastRollerMeanOmega = _instance.meanRollerOmega();
    return true;
  },

  async getRollerState(loadTorque = 0) {
    return this.step(1 / 60, loadTorque, 0.5);
  },

  async runBenchmark(steps = 2000, loadTorque = 0) {
    if (!this.enabled || !_instance) {
      return {
        stepsPerSecond: 0,
        durationMs: 0,
        finalOmega: 0,
        finalRPM: 0,
        wasmAvailable: false
      };
    }
    return _instance.benchmark(steps, loadTorque);
  },

  async runJsVsWasmBenchmark(steps = 2000) {
    if (!_instance) await this.init();
    if (!_instance) {
      return {
        wasmStepsPerSecond: 0,
        jsStepsPerSecond: 0,
        ratio: 0,
        wasmAvailable: false,
        durationMs: 0
      };
    }
    return _instance.benchmarkJsVsWasm(steps);
  },

  setEnabled(enabled: boolean) {
    _enabled = !!enabled;
    persistLabConfig('wasmPhysics', _enabled);
    console.log(`[seg-physics-bridge] WASM physics ${_enabled ? 'ENABLED' : 'disabled'}`);
  },

  async getVersion() {
    if (!_instance) await this.init();
    return _instance ? await SEGSim.getVersion() : 'WASM not available';
  },

  dispose() {
    _instance?.dispose();
    _instance = null;
  },

  setRingLoadTorque(ring: number, torque: number) {
    _instance?.setRingLoadTorque?.(ring, torque);
  },

  setRingLoadTorques(t0: number, t1: number, t2: number) {
    _instance?.setRingLoadTorques?.(t0, t1, t2);
  },

  async stepWithPerRingTorques(dt = 1 / 60) {
    if (!this.enabled || !_instance) {
      return idleStep();
    }
    const res = _instance.stepWithPerRingTorques(dt);
    return { ...res, wasm: true };
  },

  setMode(deviceId: string) {
    const m = wasmModeForDevice(deviceId);
    if (m == null) return;
    _instance?.setMode?.(m);
  },

  getMode() {
    if (_remotePlant?.mode) return wasmModeForDevice(_remotePlant.mode) ?? 0;
    return _instance?.getMode?.() ?? 0;
  },

  setDrive(drive: number) {
    _instance?.setDrive?.(drive);
  },

  setTransformerLeakage(enabled: boolean) {
    _instance?.setTransformerLeakage?.(!!enabled);
  },

  setPeltierLoadW(watts: number) {
    _instance?.setPeltierLoadW?.(Number(watts) || 0);
  },

  setPeltierPolarity(sign: number) {
    _instance?.setPeltierPolarity?.(Number(sign) < 0 ? -1 : 1);
  },

  setHeronLayout(layout) {
    _instance?.setHeronLayout?.(layout);
  },

  setLorentzFieldT(fieldT: number) {
    _instance?.setLorentzFieldT?.(Number(fieldT) || 0);
  },

  setHallCarrierMetal(metal: boolean) {
    _instance?.setHallCarrierMetal?.(!!metal);
  },

  /**
   * Lab field coupling (ADR-0011). Pass a negative T to clear the coupling.
   *
   * Returns whether the loaded binary actually took the setpoint. `src/public/
   * wasm/sim_core.wasm` is a CI artefact committed on main, so a checkout can
   * run a binary older than this knob; callers use the result to hand the frame
   * back to the JS plant rather than report a coupled B the C++ plant ignored.
   */
  setHallFieldCoupledT(fieldT: number): boolean {
    // SEGSim reports whether the *C ABI* object carries the knob — checking
    // `_instance` here would only confirm our own TS wrapper has the method.
    const t = Number(fieldT);
    return _instance?.setHallFieldCoupledT(Number.isFinite(t) ? t : -1) ?? false;
  },

  /**
   * Lab charge coupling (ADR-0013). Pass a negative V to clear the seed. Same
   * contract as `setHallFieldCoupledT`: the result says whether the loaded
   * binary took it, so an older CI artefact hands Kelvin back to the JS plant.
   */
  setKelvinSeedV(seedV: number): boolean {
    const v = Number(seedV);
    return _instance?.setKelvinSeedV(Number.isFinite(v) ? v : -1) ?? false;
  },

  /** Kelvin collection efficiency from the liquid picture; negative clears it to "everything lands". */
  setKelvinCollectionEfficiency(eff: number): boolean {
    const v = Number(eff);
    return _instance?.setKelvinCollectionEfficiency(Number.isFinite(v) ? v : -1) ?? false;
  },

  getModePlant() {
    if (_remotePlant) return _remotePlant;
    return _instance?.getModePlant?.() ?? null;
  },

  rawSim() {
    return _instance?.raw ?? null;
  },

  getParticles(maxCount = -1) {
    if (!this.enabled || !_instance) return [];
    return _instance.getParticles(maxCount) || [];
  },

  getParticleFloatView() {
    if (!this.enabled || !_instance) return null;
    return _instance.getParticleFloatView?.() ?? null;
  },

  getRollerStateFloatView() {
    if (!this.enabled || !_instance) return null;
    return _instance.getRollerStateFloatView?.() ?? null;
  },

  meanParticleRadius(sample = 256) {
    if (!this.enabled || !_instance) return 0;
    return _instance.meanParticleRadius?.(sample) ?? 0;
  },

  seedParticles(count: number) {
    _instance?.seedParticles?.(count);
  },

  stepParticles(dt: number) {
    _instance?.stepParticles?.(dt);
  },

  setNetworkEdges(edges: SEGNetworkEdgeInput[] | null | undefined) {
    _instance?.setNetworkEdges?.(edges ?? []);
  },

  updateEnergyNetwork({
    couplingEnabled,
    segPowerW,
    segEfficiencyPct,
    energyByDevice,
    enabledByDevice
  }: {
    couplingEnabled?: boolean;
    segPowerW?: number;
    segEfficiencyPct?: number;
    energyByDevice?: Record<string, number>;
    enabledByDevice?: Record<string, boolean>;
  }) {
    if (!this.enabled || !_instance) {
      return { couplingEnabled: false, labBudgetW: 0, totalAllocatedW: 0, residualW: 0 };
    }
    const input: SEGNetworkUpdateInput = {
      couplingEnabled: !!couplingEnabled,
      segPowerW: segPowerW ?? 0,
      segEfficiencyPct: segEfficiencyPct ?? 0,
      energyByDevice: energyByDevice ?? {},
      enabledByDevice: enabledByDevice ?? {}
    };
    return _instance.updateEnergyNetwork(input);
  },

  getNetworkSummary() {
    if (!this.enabled || !_instance) {
      return { couplingEnabled: false, labBudgetW: 0, totalAllocatedW: 0, residualW: 0 };
    }
    return _instance.getNetworkSummary();
  },

  getNetworkEdgeAllocatedW(edgeIndex: number) {
    if (!this.enabled || !_instance) return 0;
    return _instance.getNetworkEdgeAllocatedW(edgeIndex) ?? 0;
  },

  getNetworkDevicePower(deviceId: string) {
    if (!this.enabled || !_instance) {
      return { powerInW: 0, powerOutW: 0, efficiency: 0 };
    }
    return _instance.getNetworkDevicePowerById(deviceId);
  }
};

if (typeof window !== 'undefined') {
  segWasm.init().catch(() => {});
  window.segWasm = segWasm;
}

export default segWasm;
