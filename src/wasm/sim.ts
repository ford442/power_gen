// =============================================================
// sim.ts  –  High-level TypeScript API wrapping the sim_core WASM
// =============================================================

import { loadSimCore, getSimCore } from './index';
import type { SEGSimulatorInstance, SimCoreModule, Vec3, SimParticle } from './types';
import { SEG_STATE_FLOATS, readSegState, stepSegPlant, writeSegState, type SegPlantState } from '../physics/seg-roller-plant';
import { WASM_MODE_BY_ID, WASM_DEVICE_IDS } from '../../generated/device-catalog';

export interface SEGNetworkSummary {
  couplingEnabled: boolean;
  labBudgetW: number;
  totalAllocatedW: number;
  residualW: number;
}

export interface SEGDevicePower {
  powerInW: number;
  powerOutW: number;
  efficiency: number;
}

export interface SEGNetworkEdgeInput {
  from: string;
  to: string;
  maxWatts: number;
  efficiency?: number;
  latency?: number;
}

export interface SEGNetworkUpdateInput {
  couplingEnabled: boolean;
  segPowerW: number;
  segEfficiencyPct: number;
  /** Device id → energy level 0..1 */
  energyByDevice: Record<string, number>;
  /** Device id → enabled */
  enabledByDevice: Record<string, boolean>;
}

export interface SEGStepResult {
  omega: number;
  rpm: number;
  powerW: number;
  energyDensityJm3: number;
  simTimeS: number;
  energyLevel?: number;
  mode?: number;
}

export interface SEGBenchmarkResult {
  stepsPerSecond: number;
  durationMs: number;
  finalOmega: number;
  finalRPM: number;
  wasmAvailable: boolean;
}

export interface JsVsWasmBenchmark {
  wasmStepsPerSecond: number;
  jsStepsPerSecond: number;
  ratio: number;
  wasmAvailable: boolean;
  durationMs: number;
}

export class SEGSim {
  private _sim: SEGSimulatorInstance | null = null;
  private _simTimeS = 0;
  private _heapF32: Float32Array | null = null;
  /** Module this simulator came from when not the page's cached one (Node, tests). */
  private _mod: SimCoreModule | null = null;

  get wasmAvailable(): boolean {
    return this._sim !== null;
  }

  private constructor(sim: SEGSimulatorInstance | null, mod: SimCoreModule | null = null) {
    this._sim = sim;
    this._mod = mod;
    this._refreshHeap();
  }

  private _refreshHeap() {
    const mod = (this._mod ?? getSimCore()) as { HEAPF32?: Float32Array } | null;
    this._heapF32 = mod?.HEAPF32 ?? null;
  }

  /**
   * A simulator on an already-instantiated module — the headless experiment
   * runner in Node instantiates `sim_core.wasm` itself (no fetch, no `<script>`).
   */
  static fromModule(mod: SimCoreModule): SEGSim {
    return new SEGSim(new mod.SEGSimulator(), mod);
  }

  static async create(): Promise<SEGSim> {
    const mod = await loadSimCore();
    let sim: SEGSimulatorInstance | null = null;
    if (mod) {
      try {
        sim = new mod.SEGSimulator();
      } catch (err) {
        console.warn('[SEGSim] Could not instantiate SEGSimulator:', err);
      }
    }
    return new SEGSim(sim);
  }

  step(dt: number, loadTorque: number): SEGStepResult {
    if (this._sim) {
      this._sim.step(dt, loadTorque);
      this._simTimeS += dt;
      return {
        omega: this._sim.getOmega(),
        rpm: this._sim.getRPM(),
        powerW: this._sim.estimatePower(),
        energyDensityJm3: this._sim.magneticEnergyDensity(),
        simTimeS: this._simTimeS,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0,
        mode: this._sim.getMode?.() ?? 0
      };
    }
    this._simTimeS += dt;
    return { omega: 0, rpm: 0, powerW: 0, energyDensityJm3: 0, simTimeS: this._simTimeS };
  }

  /** Pickup and drive inputs of the SEG plant for a headless run (the app sends them with {@link stepSeg}). */
  setSegInputs(excitation: number, loadOhm: number): void {
    this._sim?.setSegExcitation?.(excitation);
    this._sim?.setSegLoadOhm?.(loadOhm);
  }

  /** `SegState` in the WASM heap, or null on a binary without it. */
  private segStateView(): Float32Array | null {
    const ptr = Number(this._sim?.getSegStatePtr?.() ?? 0) >> 2;
    this._refreshHeap();
    // Another float count is another build's plant: do not write into it.
    if (!ptr || !this._heapF32 || this._sim!.getSegStateFloatCount() !== SEG_STATE_FLOATS) return null;
    return this._heapF32.subarray(ptr, ptr + SEG_STATE_FLOATS);
  }

  /** Step the C++ SEG plant from `physics` and write the result back; false when it cannot. */
  stepSeg(physics: SegPlantState, dt: number, drive: number): boolean {
    const before = this.segStateView();
    if (!before || !this._sim) return false;
    writeSegState(physics, before);
    this._sim.setDrive(drive);
    this._sim.step(dt, 0);
    this._simTimeS += dt;
    readSegState(physics, this.segStateView()!);
    return true;
  }

  /** Mean roller orbit rate, rad/s. */
  meanRollerOmega(): number {
    const rollers = this.getRollerStateFloatView();
    const n = rollers ? rollers.length / 4 : 0;
    let s = 0;
    for (let i = 0; i < n; i++) s += rollers![i * 4 + 1];
    return n ? s / n : 0;
  }

  seedParticles(count: number): void {
    this._sim?.seedParticles(count);
  }

  stepParticles(dt: number): void {
    this._sim?.stepParticles(dt);
  }

  sampleBField(x: number, y: number, z: number): Vec3 {
    if (!this._sim) return { x: 0, y: 0, z: 0 };
    return this._sim.sampleBField({ x, y, z });
  }

  async benchmark(steps = 1000, loadTorque = 0): Promise<SEGBenchmarkResult> {
    const dt = 1 / 60;
    const t0 = performance.now();
    let finalOmega = 0;
    let finalRPM = 0;
    for (let i = 0; i < steps; i++) {
      const r = this.step(dt, loadTorque);
      finalOmega = r.omega;
      finalRPM = r.rpm;
    }
    const durationMs = performance.now() - t0;
    return {
      stepsPerSecond: steps / (durationMs / 1000),
      durationMs,
      finalOmega,
      finalRPM,
      wasmAvailable: this.wasmAvailable
    };
  }

  /**
   * Compare WASM step throughput vs a pure-JS plant-physics loop.
   */
  async benchmarkJsVsWasm(steps = 2000): Promise<JsVsWasmBenchmark> {
    const dt = 1 / 60;
    const js: SegPlantState = {
      segOmega: 0, segPhase: 0, corona: 0, energyLevel: 0, magneticFieldStrength: 0.5, segLoadOhm: 100
    };
    const tJs0 = performance.now();
    for (let i = 0; i < steps; i++) stepSegPlant(js, dt, 0.5);
    const jsMs = performance.now() - tJs0;
    const jsStepsPerSecond = steps / (jsMs / 1000);

    let wasmStepsPerSecond = 0;
    if (this.wasmAvailable) {
      this.setMode(0);
      const tW0 = performance.now();
      for (let i = 0; i < steps; i++) {
        this.step(dt, 0);
      }
      const wasmMs = performance.now() - tW0;
      wasmStepsPerSecond = steps / (wasmMs / 1000);
    }

    return {
      wasmStepsPerSecond,
      jsStepsPerSecond,
      ratio: jsStepsPerSecond > 0 ? wasmStepsPerSecond / jsStepsPerSecond : 0,
      wasmAvailable: this.wasmAvailable,
      durationMs: jsMs
    };
  }

  dispose(): void {
    this._sim?.delete();
    this._sim = null;
    this._heapF32 = null;
  }

  setRingLoadTorque(ring: number, torque: number): void {
    this._sim?.setRingLoadTorque?.(ring, torque);
  }

  setRingLoadTorques(t0: number, t1: number, t2: number): void {
    this._sim?.setRingLoadTorques?.(t0, t1, t2);
  }

  stepWithPerRingTorques(dt: number): SEGStepResult {
    if (this._sim) {
      this._sim.stepWithPerRingTorques?.(dt);
      this._simTimeS += dt;
      return {
        omega: this._sim.getOmega(),
        rpm: this._sim.getRPM(),
        powerW: this._sim.estimatePower(),
        energyDensityJm3: this._sim.magneticEnergyDensity(),
        simTimeS: this._simTimeS,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0,
        mode: this._sim.getMode?.() ?? 0
      };
    }
    this._simTimeS += dt;
    return { omega: 0, rpm: 0, powerW: 0, energyDensityJm3: 0, simTimeS: this._simTimeS };
  }

  setMode(mode: number): void {
    this._sim?.setMode?.(mode);
  }

  getMode(): number {
    return this._sim?.getMode?.() ?? 0;
  }

  setDrive(drive: number): void {
    this._sim?.setDrive?.(drive);
  }

  setTransformerLeakage(enabled: boolean): void {
    this._sim?.setTransformerLeakage?.(!!enabled);
  }

  setHallCarrierMetal(metal: boolean): void {
    this._sim?.setHallCarrierMetal?.(!!metal);
  }

  /**
   * Coupled Hall B setpoint (T); negative clears it back to the local rule.
   * Returns false when the loaded binary predates the knob (ADR-0011).
   */
  setHallFieldCoupledT(fieldT: number): boolean {
    if (typeof this._sim?.setHallFieldCoupledT !== 'function') return false;
    const t = Number(fieldT);
    this._sim.setHallFieldCoupledT(Number.isFinite(t) ? t : -1);
    return true;
  }

  /**
   * Kelvin: share of the droplets' charge that lands in the collectors, 0..1;
   * negative (or non-finite) = not measured, the plant's own 1. False when the
   * binary predates the knob.
   */
  setKelvinCollectionEfficiency(eff: number): boolean {
    if (typeof this._sim?.setKelvinCollectionEfficiency !== 'function') return false;
    const v = Number(eff);
    this._sim.setKelvinCollectionEfficiency(Number.isFinite(v) ? v : -1);
    return true;
  }

  /** Lab charge coupling (ADR-0013); false when the binary predates the knob. */
  setKelvinSeedV(seedV: number): boolean {
    if (typeof this._sim?.setKelvinSeedV !== 'function') return false;
    const v = Number(seedV);
    this._sim.setKelvinSeedV(Number.isFinite(v) ? v : -1);
    return true;
  }

  /**
   * The Heron layout preset's hydraulics (src/heron-layout.ts). The C++ plant
   * defaults to `classic`; without this call every preset would step as that one.
   */
  setHeronLayout(layout: {
    headMaxM: number; pipeLengthM: number; pipeDiameterM: number; nozzleDiameterM?: number;
    dischargeCoeff?: number; roughness?: number; pumpRate?: number; drainCoeff?: number;
  }): void {
    this._sim?.setHeronLayout?.(
      layout.headMaxM, layout.pipeLengthM, layout.pipeDiameterM, layout.nozzleDiameterM ?? 0.04,
      layout.dischargeCoeff ?? 0.35, layout.roughness ?? 0.02, layout.pumpRate ?? 2.2, layout.drainCoeff ?? 0.30
    );
  }

  /** Cold-block heat load, W (catalog setpoint `peltierLoad`). */
  setPeltierLoadW(watts: number): void {
    this._sim?.setPeltierLoadW?.(Number(watts) || 0);
  }

  /** Current direction: ≥ 0 cools the block, < 0 reverses (catalog setpoint `peltierPolarity`). */
  setPeltierPolarity(sign: number): void {
    this._sim?.setPeltierPolarity?.(Number(sign) < 0 ? -1 : 1);
  }

  setLorentzFieldT(fieldT: number): void {
    this._sim?.setLorentzFieldT?.(Number(fieldT) || 0);
  }

  getDrive(): number {
    return this._sim?.getDrive?.() ?? 0;
  }

  getModePlant() {
    if (!this._sim) return null;
    const m = this.getMode();
    if (m === 1) {
      return {
        mode: 'heron',
        head: this._sim.getHeronHead?.() ?? 0,
        vExit: this._sim.getHeronVExit?.() ?? 0,
        flowLmin: this._sim.getHeronFlowLmin?.() ?? 0,
        pressureKPa: this._sim.getHeronPressureKPa?.() ?? 0
      };
    }
    if (m === 2) {
      return {
        mode: 'kelvin',
        voltage: this._sim.getKelvinVoltage?.() ?? 0,
        voltageN: this._sim.getKelvinVoltageN?.() ?? 0,
        landedShare: this._sim.getKelvinCollectionEfficiency?.() ?? 1,
        E: this._sim.getKelvinE?.() ?? 0,
        sparkTimer: this._sim.getKelvinSparkTimer?.() ?? 0
      };
    }
    if (m === 3) {
      return {
        mode: 'solar',
        battery: this._sim.getSolarBattery?.() ?? 0
      };
    }
    if (m === 4) {
      return {
        mode: 'peltier',
        hotK: this._sim.getPeltierHotK?.() ?? 0,
        coldK: this._sim.getPeltierColdK?.() ?? 0,
        deltaT: this._sim.getPeltierDeltaT?.() ?? 0,
        voltage: this._sim.getPeltierVoltage?.() ?? 0,
        current: this._sim.getPeltierCurrent?.() ?? 0,
        powerW: this._sim.getPeltierPowerW?.() ?? 0,
        cop: this._sim.getPeltierCOP?.() ?? 0,
        qcW: this._sim.getPeltierQcW?.() ?? 0,
        qhW: this._sim.getPeltierQhW?.() ?? 0,
        // The two end bodies the mesh colours (nodes 0 and N−1, peltier_plant.h).
        blockK: this._sim.getPeltierNodeK?.(0) ?? 0,
        sinkK: this._sim.getPeltierNodeK?.((this._sim.getPeltierNodeCount?.() ?? 1) - 1) ?? 0,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    if (m === 5) {
      return {
        mode: 'mhd',
        flowU: this._sim.getMhdFlowU?.() ?? 0,
        bFieldT: this._sim.getMhdBFieldT?.() ?? 0,
        hartmann: this._sim.getMhdHartmann?.() ?? 0,
        voltage: this._sim.getMhdVoltage?.() ?? 0,
        current: this._sim.getMhdCurrent?.() ?? 0,
        powerW: this._sim.getMhdPowerW?.() ?? 0,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    if (m === 6) {
      return {
        mode: 'maglev',
        gap: this._sim.getMaglevGap?.() ?? 0,
        gapVel: this._sim.getMaglevGapVel?.() ?? 0,
        gapMm: this._sim.getMaglevGapMm?.() ?? 0,
        fieldT: this._sim.getMaglevFieldT?.() ?? 0,
        liftN: this._sim.getMaglevLiftN?.() ?? 0,
        rpm: this._sim.getMaglevRpm?.() ?? 0,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    if (m === 7) {
      return {
        mode: 'homopolar',
        omega: this._sim.getHomopolarOmega?.() ?? 0,
        angle: this._sim.getHomopolarAngle?.() ?? 0,
        rpm: this._sim.getHomopolarRpm?.() ?? 0,
        emfV: this._sim.getHomopolarEmfV?.() ?? 0,
        currentA: this._sim.getHomopolarCurrentA?.() ?? 0,
        fieldT: this._sim.getHomopolarFieldT?.() ?? 0,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    if (m === 8) {
      return {
        mode: 'transformer',
        i1: this._sim.getTransformerI1?.() ?? 0,
        i2: this._sim.getTransformerI2?.() ?? 0,
        v1: this._sim.getTransformerV1?.() ?? 0,
        v2: this._sim.getTransformerV2?.() ?? 0,
        k: this._sim.getTransformerK?.() ?? 0,
        fluxN: this._sim.getTransformerFluxN?.() ?? 0,
        leakage: !!this._sim.getTransformerLeakage?.(),
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    if (m === 9) {
      return {
        mode: 'vdg',
        voltage: this._sim.getVdgVoltage?.() ?? 0,
        beltMps: this._sim.getVdgBeltMps?.() ?? 0,
        chargeC: this._sim.getVdgChargeC?.() ?? 0,
        sparkHz: this._sim.getVdgSparkHz?.() ?? 0,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    if (m === 10) {
      return {
        mode: 'hall',
        voltage: this._sim.getHallVoltage?.() ?? 0,
        current: this._sim.getHallCurrent?.() ?? 0,
        fieldT: this._sim.getHallFieldT?.() ?? 0,
        coeff: this._sim.getHallCoeff?.() ?? 0,
        carrierMetal: !!this._sim.getHallCarrierMetal?.(),
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    if (m === 11) {
      return {
        mode: 'lorentz-sled',
        sledVms: this._sim.getLorentzSledVms?.() ?? 0,
        currentA: this._sim.getLorentzCurrentA?.() ?? 0,
        fieldT: this._sim.getLorentzFieldT?.() ?? 0,
        forceN: this._sim.getLorentzForceN?.() ?? 0,
        positionM: this._sim.getLorentzPositionM?.() ?? 0,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    if (m === 12) {
      return {
        mode: 'jumping-ring',
        ringHeightM: this._sim.getRingHeightM?.() ?? 0,
        ringCurrentA: this._sim.getRingCurrentA?.() ?? 0,
        ringPrimaryIA: this._sim.getRingPrimaryIA?.() ?? 0,
        ringForceN: this._sim.getRingForceN?.() ?? 0,
        ringCouplingK: this._sim.getRingCouplingK?.() ?? 0,
        energyLevel: this._sim.getEnergyLevel?.() ?? 0
      };
    }
    return {
      mode: 'seg',
      omega: this._sim.getOmega(),
      rpm: this._sim.getRPM(),
      omegaF64: this._sim.getOmegaF64?.() ?? this._sim.getOmega()
    };
  }

  getParticles(maxCount = -1): SimParticle[] {
    if (!this._sim) return [];
    const total = this._sim.numParticles();
    const n = maxCount >= 0 && maxCount < total ? maxCount : total;
    const out: SimParticle[] = [];
    for (let i = 0; i < n; i++) out.push(this._sim.getParticle(i));
    return out;
  }

  /**
   * Zero-copy Float32Array view of particle buffer (x,y,z,phase,vx,vy,vz,aux).
   * Invalidated after next WASM heap growth — call again each frame.
   */
  getParticleFloatView(): Float32Array | null {
    if (!this._sim) return null;
    this._refreshHeap();
    if (!this._heapF32) return null;
    const ptr = Number(this._sim.getParticleBufferPtr?.() ?? 0);
    const floats = this._sim.getParticleFloatCount?.() ?? 0;
    if (!ptr || floats <= 0) return null;
    const byteOffset = ptr;
    const index = byteOffset / 4;
    if (!Number.isInteger(index)) return null;
    try {
      return this._heapF32.subarray(index, index + floats);
    } catch {
      return null;
    }
  }

  /**
   * Zero-copy view of packed roller state [angle, omega, radius, height] × N.
   */
  getRollerStateFloatView(): Float32Array | null {
    if (!this._sim) return null;
    this._sim.packRollerState?.();
    this._refreshHeap();
    if (!this._heapF32) return null;
    const ptr = Number(this._sim.getRollerStatePtr?.() ?? 0);
    const floats = this._sim.getRollerStateFloatCount?.() ?? 0;
    if (!ptr || floats <= 0) return null;
    const index = ptr / 4;
    if (!Number.isInteger(index)) return null;
    try {
      return this._heapF32.subarray(index, index + floats);
    } catch {
      return null;
    }
  }

  /** Mean particle |position| for WASM vs GPU diff metrics */
  meanParticleRadius(sample = 256): number {
    const view = this.getParticleFloatView();
    if (!view || view.length < 8) {
      const parts = this.getParticles(sample);
      if (!parts.length) return 0;
      let s = 0;
      for (const p of parts) s += Math.hypot(p.x, p.y, p.z);
      return s / parts.length;
    }
    const n = Math.min(sample, view.length / 8);
    let s = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      s += Math.hypot(view[o], view[o + 1], view[o + 2]);
    }
    return s / Math.max(1, n);
  }

  /** Flat edge list: fromMode, toMode, maxWatts, efficiency, latencyS per edge. */
  setNetworkEdges(edges: SEGNetworkEdgeInput[]): void {
    if (!this._sim?.setNetworkEdges) return;
    const flat: number[] = [];
    for (const e of edges) {
      const from = WASM_MODE_BY_ID[e.from];
      const to = WASM_MODE_BY_ID[e.to];
      if (from === undefined || to === undefined) continue;
      flat.push(from, to, e.maxWatts, e.efficiency ?? 1, e.latency ?? 0);
    }
    this._sim.setNetworkEdges(flat);
    this._networkEdges = edges.filter(
      (e) => WASM_MODE_BY_ID[e.from] !== undefined && WASM_MODE_BY_ID[e.to] !== undefined
    );
  }

  /**
   * Per-frame: levels then enabled flags go straight into the C++ scratch via
   * HEAPF32 (no JS→vector marshalling, nothing to .delete()).
   */
  updateEnergyNetwork(input: SEGNetworkUpdateInput): SEGNetworkSummary {
    const sim = this._sim;
    // Throw, not a zero summary: a stale (< 1.5.0) sim_core has no scratch
    // exports, and EnergyNetwork only falls back to the JS bus on a throw.
    if (!sim?.updateEnergyNetworkFromScratch || !sim.getScratchPtr) {
      throw new Error('sim_core has no updateEnergyNetworkFromScratch (stale binary?)');
    }
    const n = WASM_DEVICE_IDS.length;
    const ptr = Number(sim.getScratchPtr(2 * n));
    this._refreshHeap();
    const heap = this._heapF32;
    if (!heap || !ptr) throw new Error('sim_core scratch unavailable (no HEAPF32)');
    const base = ptr >> 2;
    for (let i = 0; i < n; i++) {
      const id = WASM_DEVICE_IDS[i];
      heap[base + i] = input.energyByDevice[id] ?? 0;
      heap[base + n + i] = input.enabledByDevice[id] !== false ? 1 : 0;
    }
    sim.updateEnergyNetworkFromScratch(
      input.couplingEnabled,
      input.segPowerW,
      input.segEfficiencyPct,
      n
    );
    return this.getNetworkSummary();
  }

  /**
   * The C ABI instance (abi.generated.ts), for lazy chunks that drive an export this wrapper
   * does not (plant snapshots: src/wasm/plant-state-io.ts).
   */
  get raw(): SEGSimulatorInstance | null {
    return this._sim;
  }

  getNetworkSummary(): SEGNetworkSummary {
    const s = this._sim?.getNetworkSummary?.();
    if (!s) {
      return { couplingEnabled: false, labBudgetW: 0, totalAllocatedW: 0, residualW: 0 };
    }
    return {
      couplingEnabled: !!s.couplingEnabled,
      labBudgetW: s.labBudgetW ?? 0,
      totalAllocatedW: s.totalAllocatedW ?? 0,
      residualW: s.residualW ?? 0
    };
  }

  getNetworkEdgeAllocatedW(edgeIndex: number): number {
    return this._sim?.getNetworkEdgeAllocatedW?.(edgeIndex) ?? 0;
  }

  getNetworkDevicePowerById(deviceId: string): SEGDevicePower {
    const mode = WASM_MODE_BY_ID[deviceId];
    if (mode === undefined) return { powerInW: 0, powerOutW: 0, efficiency: 0 };
    const p = this._sim?.getNetworkDevicePower?.(mode);
    return {
      powerInW: p?.powerInW ?? 0,
      powerOutW: p?.powerOutW ?? 0,
      efficiency: p?.efficiency ?? 0
    };
  }

  getNetworkEdges(): SEGNetworkEdgeInput[] {
    return this._networkEdges;
  }

  private _networkEdges: SEGNetworkEdgeInput[] = [];

  static async getVersion(): Promise<string> {
    const mod = await loadSimCore();
    return mod ? mod.sim_core_version() : 'sim_core (WASM not built)';
  }
}
