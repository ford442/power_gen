/**
 * LabSession — shared plant / mode / telemetry host (ADR-0009).
 *
 * GPU backends consume this object; they do not own operator, WASM apply,
 * energy-network policy, or TelemetryHub.publishFrame.
 */
import type { CircuitAccess } from '../circuit/keys';
import { CameraController } from '../camera-controller';
import { HardwareBridge, TWIN_MODES } from '../hardware-bridge';
import type { MultiDeviceCamera } from '../multi-device-camera';
import { getAllSimDeviceIds } from '../devices/device-registry';
import { WASM_DEVICE_IDS } from '../../generated/device-catalog';
import {
  getHeronLayout,
  HERON_LAYOUT_PRESETS,
  parseHeronLayoutPreset,
  type HeronLayoutPresetId
} from '../heron-layout';
import { isDeviceActive as isDeviceVisible } from '../renderers/shared/device-view';
import { EnergyNetwork, syncEnergyCouplingDisclaimer } from '../renderers/shared/energy-network';
import { FIELD_COUPLING_EDGES, FieldNetwork, syncFieldCouplingDisclaimer } from '../renderers/shared/field-network';
import {
  CHARGE_COUPLING_EDGES,
  ChargeNetwork,
  syncChargeCouplingDisclaimer
} from '../renderers/shared/charge-network';
import {
  parseAnomalousEffects,
  parsePrototypePreset,
  parseSegLayoutPreset
} from '../renderers/shared/url-params';
import type { PrototypePreset } from '../renderers/shared/url-params';
import { stepDevicePhysics, type HeronLayout } from '../renderers/shared/device-physics';
import { SimRateController, type SimRateLoad } from '../sim-rate-controller';
import { SessionClock } from './session-clock';
import { segOperator } from '../seg-operator-state';
import { telemetryHub, TelemetryHub } from '../telemetry-hub';
import { tickFrameClock } from '../frame-clock';
import { segWasm } from '../wasm/seg-physics-bridge';
import { collectDeviceEnergies, meterLabEnergy, meterScalarFlux, gpuChores } from '../gpu-chores';
import { buildHardwareTwinTelemetry } from '../visualizer/hardware-twin';
import { SessionTwin } from '../twin/session-twin';
import type { HardwareTwinTelemetry } from '../telemetry/types';
import type { PublishFrameScientific } from '../telemetry/types';
import {
  applyWasmPlant,
  type SessionDevice,
  type SessionDeviceMap
} from './apply-wasm-plant';
import { PlantWorkerHost, type PlantStats } from './plant-worker-host';
import { SEG_DRIVE } from '../../generated/physics-constants';
import { segCorona, segLayoutIndex, segPolaritySign } from '../physics/seg-roller-plant';
import { advanceSegPhase, advanceSegSlipPhase } from '../seg-kinematics';
import { coerceLabField, labConfig, persistLabConfig, setLabUrlParam } from '../config/lab-config';

export type { SessionDevice, SessionDeviceMap } from './apply-wasm-plant';
export type { PlantStats } from './plant-worker-host';

export type LabRendererId = 'webgpu' | 'webgl2';

type HeronLayoutWithMeta = HeronLayout & { name: string; description: string };

export interface LabSessionQuality {
  qualityLevel?: number;
  qualityTier?: string;
  frameTimeMs?: number;
  gpuTimeMs?: number;
}

/**
 * A live scripted experiment riding the session clock (src/experiments/
 * live-runner.ts). Typed here so the entry chunk never imports the runner.
 */
/** What the session needs of the Circuit Lab host (src/circuit/host.ts). */
export interface LabCircuitStepper extends CircuitAccess {
  /** ADR-0009 epoch rules: reset on operator RESET (standby) and around replay. */
  syncEpoch(epoch: number, standby: boolean, replay: boolean): void;
  stepBatch(simSteps: readonly number[], drive: number): void;
  /** Whether the circuit steps this bench (its own plant skips it). */
  owns(deviceId: string): boolean;
  /** Back to the netlist's initial conditions (a timeline branch cannot rewind the solver). */
  reset?(): void;
}

/** What the session needs of the home ↔ scooter bus (src/mobility/network.ts, a lazy chunk). */
export interface LabMobilityStepper {
  readonly couplingEnabled: boolean;
  /** Whether the bus steps this bench now (its state then survives a focus change). */
  owns(deviceId: string): boolean;
  /** Couple and step both benches over the batch. */
  step(batch: PlantBatch): void;
  setCouplingEnabled(enabled: boolean): void;
  /** The running day as a LabConfig `homeMobilityState`, or null while off. */
  share(): string | null;
  /** Continue a shared day; false when the text is not one. */
  applyShare(text: string): boolean;
}

/** What the session tells the timeline recorder (src/timeline/, a lazy chunk). */
export interface LabTimelineTap {
  /** Start of `stepPlant`, before this frame changes any plant. */
  frameStart(): void;
  /** End of `publishFrame`; `dt` is the frame's lab seconds. */
  frameEnd(dt: number): void;
}

export interface LabExperimentClock {
  /**
   * Before the plant steps this frame's substeps (knob writes land here).
   * Returns the substeps to step instead — a batch cut short so the run never
   * steps past its next step or sample — or null to keep the frame's own.
   */
  beforeStep(simSteps: readonly number[], replayLocked: boolean): number[] | null;
  /** After the frame's device physics and hub publish (samples are read here). */
  afterPublish(): void;
}

/**
 * One frame's plant batch — what `stepPlant` stepped the operator / C++ plant
 * over. Backends step every JS device plant over the same `simSteps` at the
 * same `drive` (`stepDevicePhysicsBatch`), so all plants share one clock.
 */
export interface PlantBatch {
  simSteps: number[];
  replayLocked: boolean;
  useWasm: boolean;
  drive: number;
  /** The clock held this frame (paused, not a step): nothing simulated moves. */
  held: boolean;
}

export class LabSession {
  /** The page's session (the last one constructed) — lazy chunks such as plant snapshots reach it here. */
  static active: LabSession | null = null;

  rendererId: LabRendererId = 'webgpu';

  currentView = 'overview';
  devicesEnabled: Record<string, boolean> = Object.fromEntries(
    getAllSimDeviceIds().map((id) => [id, true])
  );
  /** Plant view — backends register the same object refs as visualizer.devices. */
  devices: SessionDeviceMap = {};

  energyNetwork = new EnergyNetwork();
  /** Optional live B coupling between plants (ADR-0011) — off by default. */
  fieldNetwork = new FieldNetwork();
  /** Optional Kelvin seed from the VdG sphere (ADR-0013) — off by default. */
  chargeNetwork = new ChargeNetwork();
  camera = new CameraController();
  cameraController: MultiDeviceCamera | null = null;
  simRateController = new SimRateController();
  /** Pause / step / slow motion (session-clock.ts). Backends call `clock.frame(wallDt)`. */
  clock = new SessionClock();

  hardwareBridge: HardwareBridge;
  hardwareTargetPhase = 0;
  hardwareTargetSpeed = 0;
  hardwareShadow = { phaseError: 0, rpmError: 0 };
  hardwareTwinTelemetry: HardwareTwinTelemetry | null = null;
  /** Estimator, calibration profile and calibration run (#257, twin/session-twin.ts). */
  twin: SessionTwin;

  speedMult = 1;
  segOmega = 0;
  /** SEG roller phase, rad — plant state (`segOperator.physics.segPhase`), read by every SEG view. */
  get segPhase(): number { return segOperator.physics.segPhase || 0; }
  /** Per ring, how far its rollers' spin has run from no-slip, rad. */
  get segSlipPhase(): readonly number[] { return segOperator.physics.segSlipPhase; }
  /** +1 = the ring poles alternate, −1 = all rings the same way up (`segRingPole`). */
  get segPolarity(): number { return segOperator.segPolarity; }
  corona = 0;
  replayLocked = false;

  prototypePreset: PrototypePreset;
  anomalousEffectsEnabled: boolean;
  segLayoutPreset: string;
  heronLayoutPreset: string;
  heronLayout: HeronLayoutWithMeta | null = null;

  /**
   * Off-frame plant step (null → always in-loop: no `Worker`, or
   * `?plantWorker=0`). See plant-worker-host.ts for the one-frame delay.
   */
  plantWorker: PlantWorkerHost | null = PlantWorkerHost.create();
  plantStats: PlantStats = {
    backend: 'in-loop',
    fallbackReason: this.plantWorker ? 'worker starting' : PlantWorkerHost.unavailableAtBoot,
    mainMs: 0,
    workerMs: 0,
    latencyFrames: 0,
    pendingSteps: 0,
    droppedResults: 0,
    wasmInWorker: false
  };

  /**
   * First in-loop WASM plant exception. Once set, the plant steps in JS for the
   * rest of the session (not persisted): a plant error must not stop the frame.
   */
  wasmPlantError: string | null = null;
  private _busErrorLogged = false;

  /** The running live experiment, if any — see {@link LabExperimentClock}. */
  experimentClock: LabExperimentClock | null = null;

  /** Records frames for rewind (docs/TIMELINE.md); null until that chunk loads. */
  timeline: LabTimelineTap | null = null;

  /**
   * The wired Circuit Lab netlist (#256, ADR-0018), if one is loaded — a
   * `CircuitHost` (src/circuit/host.ts, a lazy chunk). Stepped on the batch's
   * substeps before any plant, so a circuit-owned bench reads this frame's
   * circuit and its own plant skips (`_circuitOwned`).
   */
  circuit: LabCircuitStepper | null = null;
  /**
   * The circuit as a LabConfig `circuit` value for share links / `.lab.json`
   * (an example id while unedited, else the document) — set by the lazy
   * circuit chunk, so the entry chunk can capture it synchronously.
   */
  circuitShare: (() => string | Record<string, unknown> | null) | null = null;

  /** Home solar ↔ e-scooter energy transfer (ADR-0023); null until it is first switched on. */
  mobility: LabMobilityStepper | null = null;

  /** This frame's {@link PlantBatch} (null before the first `stepPlant`). */
  plantBatch: PlantBatch | null = null;

  /**
   * `hardwareBridge.lastSensorUpdate` when a snapshot was restored, while the
   * closed-loop override waits for a newer sample (`holdClosedLoopForSnapshot`).
   */
  private closedLoopHeldAt: number | null = null;

  /** Force arrows on the SEG rollers (seg-hold-panel.ts draws them). */
  segForces: boolean;

  constructor() {
    LabSession.active = this;
    this.hardwareBridge = new HardwareBridge({
      onError: (e: unknown) => console.error('[HardwareBridge]', e)
    });
    this.twin = new SessionTwin(this.hardwareBridge);

    this.prototypePreset = parsePrototypePreset();
    this.anomalousEffectsEnabled = parseAnomalousEffects(this.prototypePreset);
    this.segLayoutPreset = parseSegLayoutPreset(undefined, this.prototypePreset);
    segOperator.segPolarity = segPolaritySign(labConfig().segPolarity);
    this.segForces = labConfig().segForces;
    this.heronLayoutPreset = parseHeronLayoutPreset();
    applyResolvedHeronLayout(this);
    publishHeronLayoutPreset(this.heronLayoutPreset);
  }

  attachDevices(devices: Record<string, unknown>): void {
    this.devices = devices as SessionDeviceMap;
  }

  isDeviceActive(deviceId: string): boolean {
    return isDeviceVisible(this.currentView, this.devicesEnabled, deviceId);
  }

  isOverviewMode(): boolean {
    return !this.currentView || this.currentView === 'overview';
  }

  plantFocus(): string {
    return this.currentView === 'overview' ? 'seg' : this.currentView;
  }

  /**
   * Operator + optional WASM plant. Backends then run GPU/CPU device visuals.
   *
   * With a plant worker the step itself runs off the animation frame and this
   * applies the *previous* batch's result (one frame of latency); otherwise
   * the operator / C++ plant step in-loop exactly as before.
   */
  stepPlant(deltaTime: number, speed: number, quality: LabSessionQuality = {}): PlantBatch {
    const t0 = performance.now();
    this.timeline?.frameStart();
    this.speedMult = speed;
    // A single or fixed step is the same plant step on any machine: no load-based caps.
    const load: SimRateLoad = this.clock.stepping || this.clock.fixedStep !== null ? {} : {
      qualityLevel: quality.qualityLevel,
      frameTimeMs: quality.frameTimeMs,
      gpuTimeMs: quality.gpuTimeMs
    };
    const frameSteps = this.simRateController.tick(deltaTime, speed, load);
    const replayLocked = !!(segOperator.replayMode || telemetryHub.isReplayMode?.());
    this.replayLocked = replayLocked;
    // Experiment knobs first, so the buses, the C++ knob sync and the JS
    // plants all step from the values written for this batch (which a live
    // run may cut short at its next step or sample).
    const simSteps = this.experimentClock?.beforeStep(frameSteps, replayLocked) ?? frameSteps;
    const useWasm = segWasm.enabled && !replayLocked && this.wasmPlantError === null;
    const drive = segOperator.getDrive();
    segOperator.segLayoutIndex = segLayoutIndex(this.segLayoutPreset);
    const focus = this.plantFocus();

    // Charge then field coupling run *before* any plant steps, so the C++
    // plants (via syncWasmFocusKnobs below) and the JS fallbacks both see the
    // same seed V and B this frame. With coupling off each restores the
    // device's local bench value, so the default boot is the isolated
    // classroom it has always been. The two buses write disjoint keys and
    // neither reads the other's output. Energy accounting stays in
    // publishFrame, after the step — it reads plants, it never writes them.
    if (!replayLocked) this.stepOffFocusCouplingSources(simSteps, drive);
    this.chargeNetwork.update({ devices: this.devices, devicesEnabled: this.devicesEnabled });
    this.fieldNetwork.update({ devices: this.devices, devicesEnabled: this.devicesEnabled });

    // Circuit Lab: one plant ⇄ circuit exchange per substep, before the plants.
    const circuit = this.circuit;
    if (circuit) {
      circuit.syncEpoch(segOperator.epoch, segOperator.status === 'standby', replayLocked);
      if (!replayLocked) circuit.stepBatch(simSteps, drive);
    }

    const worker = this.plantWorker;
    const fallbackReason = replayLocked
      ? 'replay'
      : (worker ? worker.unavailableReason(useWasm) : PlantWorkerHost.unavailableAtBoot);

    if (worker && fallbackReason === null) {
      worker.step({ devices: this.devices, focus, simSteps, drive, useWasm, beforePost: () => this.applyClosedLoop() });
    } else {
      worker?.cancel();
      this.applyClosedLoop();
      let stepJs = !useWasm && !replayLocked;
      if (useWasm) {
        try {
          applyWasmPlant({ devices: this.devices, focus, simSteps, drive });
        } catch (err) {
          this.wasmPlantError = err instanceof Error ? err.message : String(err);
          console.warn('[LabSession] WASM plant step failed — JS plant for the rest of the session:', err);
          stepJs = true;
        }
      }
      if (stepJs) {
        for (const subDt of simSteps) {
          if (subDt > 0) segOperator.step(subDt);
        }
      }
    }

    this.segOmega = segOperator.physics.segOmega;
    this.corona = segOperator.physics.corona;
    // The one integration of SEG roller motion (seg-kinematics.ts): sim time
    // only, so pause, slow motion, replay, rewind and snapshots all carry it.
    let simDt = 0;
    for (const subDt of simSteps) if (subDt > 0) simDt += subDt;
    segOperator.physics.segPhase = advanceSegPhase(segOperator.physics.segPhase, this.segOmega, simDt);
    advanceSegSlipPhase(segOperator.physics.segSlipPhase, segOperator.physics, simDt);
    this.plantStats = {
      backend: fallbackReason === null ? 'worker' : 'in-loop',
      fallbackReason,
      mainMs: performance.now() - t0,
      latencyFrames: fallbackReason === null ? 1 : 0,
      ...(worker
        ? worker.stats()
        : { workerMs: 0, pendingSteps: 0, droppedResults: 0, wasmInWorker: false })
    };
    this.plantBatch = { simSteps, replayLocked, useWasm, drive, held: this.clock.held };
    // Last: the timeline logs a plant step against the batch it belongs to.
    this.mobility?.step(this.plantBatch);
    return this.plantBatch;
  }

  /**
   * Keep a coupling source live while you look at its destination.
   *
   * In a focus view the backends only step the focused bench, so with Kelvin
   * focused the VdG sphere would sit at whatever voltage it held when the view
   * changed — usually the 0 it was created with — and the "coupled" seed would
   * be a frozen number; likewise a Halbach array whose segment count you change
   * while the Hall strip is focused would never update the coupled B. While a
   * bus is on and a destination is focused, step each live source's JS plant
   * **physics only** (no particles, mesh or GPU work) over the same substeps.
   * No double-stepping: the source is never the focused device here, and in
   * overview the backend loop owns it. The JS plants are golden-matched to the
   * C++ ones, so this holds under `?wasmPhysics=1` too, where the C++ plant is
   * busy with the focused bench. The headless experiment bench
   * (src/experiments/bench.ts) runs the same rule.
   */
  private stepOffFocusCouplingSources(simSteps: number[], drive: number): void {
    if (this.isOverviewMode()) return;
    const sources = new Set<string>();
    if (this.chargeNetwork.couplingEnabled) {
      for (const edge of CHARGE_COUPLING_EDGES) if (edge.to === this.currentView) sources.add(edge.from);
    }
    if (this.fieldNetwork.couplingEnabled) {
      for (const edge of FIELD_COUPLING_EDGES) if (edge.to === this.currentView) sources.add(edge.from);
    }
    for (const id of sources) {
      if (id === this.currentView || this.devicesEnabled[id] === false) continue;
      const src = this.devices[id];
      const state = src?.physicsState ?? src?.physics;
      if (!state) continue;
      for (const subDt of simSteps) {
        if (subDt > 0) stepDevicePhysics(state, subDt, drive);
      }
    }
  }

  /**
   * A restored plant snapshot owns ω at its epoch boundary. In closed-loop
   * twin mode the per-frame sensor override would otherwise re-apply the last
   * reading — taken *before* the restore — on the very next frame, so the
   * snapshot's ω would never be seen. Hold the override until the bridge
   * reports a sample newer than this call; that sample (the real rotor) then
   * wins again, as closed loop promises. Called by `restoreLabSnapshot`.
   */
  holdClosedLoopForSnapshot(): void {
    const hw = this.hardwareBridge;
    this.closedLoopHeldAt = hw?.isConnected ? hw.lastSensorUpdate : null;
  }

  /**
   * Closed-loop twin: write the rig's rotor into the SEG plant — the twin's
   * *filtered* ω (#257), or the raw sample without an estimator. Runs before
   * the step (the in-loop JS plant and the plant worker integrate from it)
   * and again after it (the display shows the rig). After a snapshot restore
   * the snapshot's ω holds until a sensor sample newer than the restore
   * arrives (see holdClosedLoopForSnapshot). The C++ SEG plant steps from the
   * same `segOperator.physics`, so it follows the rig too.
   */
  private applyClosedLoop(): void {
    const hw = this.hardwareBridge;
    // A paused plant stays as it was: the rig's rotor is not written into it.
    if (!hw?.isConnected || this.clock.held) return;
    const held = this.closedLoopHeldAt !== null && hw.lastSensorUpdate <= this.closedLoopHeldAt;
    if (!held) this.closedLoopHeldAt = null;
    if (hw.twinMode !== TWIN_MODES.CLOSED || hw.isSensorStale || held) return;
    const rpm = this.twin.closedLoopRpm() ?? HardwareBridge.sanitizeRpm(hw.actualRpm);
    const wNorm = Math.min(1, Math.abs(rpm) / SEG_DRIVE.omegaRefRpm);
    this.segOmega = wNorm;
    this.corona = segCorona(wNorm);
    segOperator.physics.segOmega = wNorm;
    segOperator.physics.corona = this.corona;
  }

  /**
   * @param wallDt Real seconds: the rig is physical, so slow motion does not
   * slow its phase reference. While the clock is paused the rig is told to
   * coast (a running calibration and manual mode carry on).
   */
  syncHardwareTwin(wallDt: number): void {
    const hw = this.hardwareBridge;
    if (!hw?.isConnected) {
      this.hardwareTwinTelemetry = null;
      this.hardwareShadow = { phaseError: 0, rpmError: 0 };
      this.closedLoopHeldAt = null;
      return;
    }

    const tel = segOperator.computeTelemetry(0);
    const simRpm = HardwareBridge.sanitizeRpm(tel.rpmDisplay || 0);
    const simVoltage = Number.isFinite(tel.voltage) ? tel.voltage : 0;
    const simCurrent = Number.isFinite(tel.current) ? tel.current : 0;
    // A calibration run commands its staircase instead of the sim (through
    // setTarget, so every bridge clamp and watchdog still applies).
    const excite = this.twin.excitationRpm(performance.now());
    const cmdRpm = excite ?? simRpm;
    const paused = this.clock.paused;
    if (!hw.manualMode && hw.controlMode === 0 && !(paused && excite === null)) {
      this.hardwareTargetPhase += cmdRpm * 6.0 * Math.max(0, wallDt);
      this.hardwareTargetSpeed = cmdRpm;
    }
    const simPhase = ((this.hardwareTargetPhase % 360) + 360) % 360;

    if (!hw.manualMode) {
      if (excite !== null) hw.setTarget(simPhase, excite, 0);
      else {
        const drive = segOperator.isRunning && !paused;
        hw.setTarget(simPhase, drive ? simRpm : 0, drive ? 0 : 2);
      }
    }

    hw.update({ simPhase, simRpm, simVoltage, simCurrent });
    this.applyClosedLoop();

    this.hardwareShadow = {
      phaseError: hw.shadow.phaseErrorDeg,
      rpmError: hw.shadow.rpmError
    };
    this.hardwareTwinTelemetry = buildHardwareTwinTelemetry(hw, this.twin);
  }

  updateTachometer(): void {
    const el = document.getElementById('tachometer');
    if (!el) return;
    const src = this.simRateController;
    const fill = el.querySelector('.tach-fill') as HTMLElement | null;
    const label = el.querySelector('.tach-label') as HTMLElement | null;
    if (fill) {
      fill.style.width = `${(src.tachFill * 100).toFixed(1)}%`;
      fill.style.background = `hsl(${src.tachHue}, 100%, 50%)`;
      if (src.isOverdrive) fill.classList.add('overdrive');
      else fill.classList.remove('overdrive');
    }
    if (label) {
      label.textContent = `${src.speedMult.toFixed(2)}×`;
      label.style.color = `hsl(${src.tachHue}, 100%, 65%)`;
    }
  }

  /**
   * Energy network + hub publish. Call after backend device physics for the frame.
   */
  publishFrame(dt: number, totalParticles: number, extraScientific: PublishFrameScientific = {}): PublishFrameScientific {
    try {
      const published = this._publishFrame(dt, totalParticles, extraScientific);
      this.timeline?.frameEnd(dt);
      return published;
    } finally {
      // UI on its own cadence (src/frame-clock.ts) repaints after this frame's publish.
      tickFrameClock();
    }
  }

  private _publishFrame(dt: number, totalParticles: number, extraScientific: PublishFrameScientific): PublishFrameScientific {
    const omega = this.segOmega || 0;
    const lab = meterLabEnergy(collectDeviceEnergies(this.devices));
    const flux = meterScalarFlux(
      Object.values(this.devices).map((d) => d.scaledParticleCount || d.particleCount || 0),
      this.speedMult
    );
    const particleFlux = flux.particleFlux || (totalParticles * Math.max(0.05, this.speedMult));
    const scientific: PublishFrameScientific = {
      particleFlux,
      maxFieldMagnitude: 0.7048 * (0.35 + 0.65 * Math.min(1, Math.abs(omega))),
      avgEnergyDensity: lab.avgEnergyDensity,
      labEnergySum: lab.labEnergySum,
      labEnergyRms: lab.labEnergyRms,
      choresBackend: gpuChores.breadcrumb().backend,
      ...extraScientific
    };
    const segTelemetry = segOperator.computeTelemetry(dt);
    // EnergyNetwork already drops a failing WASM bus to JS (energyBus breadcrumb);
    // this only keeps an unexpected JS-bus bug from stopping the frame loop.
    let netSnap: ReturnType<EnergyNetwork['update']> | null = null;
    try {
      netSnap = this.energyNetwork.update({
        devices: this.devices,
        devicesEnabled: this.devicesEnabled,
        segPowerW: segTelemetry.power,
        segEfficiencyPct: segTelemetry.efficiency,
        deltaTime: dt
      });
    } catch (err) {
      if (!this._busErrorLogged) console.error('[LabSession] energy bus update failed:', err);
      this._busErrorLogged = true;
    }
    if (netSnap) {
      syncEnergyCouplingDisclaimer(netSnap.couplingEnabled, netSnap);
    }
    const fieldSnap = this.fieldNetwork.getSnapshot();
    syncFieldCouplingDisclaimer(fieldSnap.couplingEnabled, fieldSnap);
    const chargeSnap = this.chargeNetwork.getSnapshot();
    syncChargeCouplingDisclaimer(chargeSnap.couplingEnabled, chargeSnap);
    if (this.replayLocked) {
      return scientific;
    }
    telemetryHub.publishFrame({
      dt,
      view: this.currentView || 'overview',
      renderer: this.rendererId,
      devicePhysics: TelemetryHub.collectDevicePhysics(this.devices),
      scientific,
      segTelemetry,
      energyNetwork: netSnap
        ? {
            couplingEnabled: netSnap.couplingEnabled,
            labBudgetW: netSnap.labBudgetW,
            totalAllocatedW: netSnap.totalAllocatedW,
            residualW: netSnap.residualW,
            devices: netSnap.devices
          }
        : null,
      fieldNetwork: fieldSnap,
      chargeNetwork: chargeSnap,
      hardwareTwin: this.hardwareTwinTelemetry ?? null
    });
    this.experimentClock?.afterPublish();
    return scientific;
  }

  /** Mode-change hub poke (dt=0) so gauges follow focus immediately. */
  publishModeTelemetry(): void {
    telemetryHub.publishFrame({
      dt: 0,
      view: this.currentView || 'overview',
      renderer: this.rendererId,
      devicePhysics: TelemetryHub.collectDevicePhysics(this.devices),
      hardwareTwin: this.hardwareTwinTelemetry ?? null
    });
  }

  /**
   * Plant half of setMode: view, camera focus, device reset, hub poke.
   * Backends run GPU-only follow-up (glTF, layout uniforms).
   */
  setMode(mode: string): { prev: string; view: string } {
    const prev = this.currentView;
    this.currentView = mode || 'overview';
    if (this.currentView === 'overview') {
      this.cameraController?.showOverview?.();
    } else {
      this.cameraController?.focusOnDevice?.(this.currentView);
    }
    if (this.currentView && this.currentView !== 'overview' && this.currentView !== prev
      && !this.mobility?.owns(this.currentView)) {
      this.devices[this.currentView]?.resetForModeEntry?.();
    }
    if (isWasmPlantModeSafe(this.plantFocus()) && segWasm.enabled) {
      segWasm.setMode(this.plantFocus());
    }
    this.publishModeTelemetry();
    return { prev, view: this.currentView };
  }

  persistSegLayoutPreset(presetName: string): void {
    this.segLayoutPreset = presetName;
    const layout = coerceLabField('layout', presetName);
    if (layout) setLabUrlParam('layout', layout);
  }

  persistHeronLayoutPreset(presetName: string): HeronLayoutWithMeta | null {
    if (!(Object.values(HERON_LAYOUT_PRESETS) as string[]).includes(presetName)) return null;
    this.heronLayoutPreset = presetName;
    this.heronLayout = getHeronLayout(presetName as HeronLayoutPresetId);
    publishHeronLayoutPreset(presetName);
    const heron = this.devices.heron;
    const phys = heron?.physicsState ?? heron?.physics;
    if (phys) {
      phys.heronLayoutId = presetName;
      phys.heronHeadMax = this.heronLayout.headMaxM;
      phys.heronHead = Math.min(phys.heronHead, this.heronLayout.headMaxM);
    }
    const preset = coerceLabField('heronLayout', presetName);
    if (preset) {
      persistLabConfig('heronLayout', preset);
      setLabUrlParam('heronLayout', preset);
    }
    return this.heronLayout;
  }

  async maybeConnectMockHardware(): Promise<void> {
    try {
      if (labConfig().mockHardware) {
        await this.hardwareBridge.connectMock();
        this.hardwareBridge.setTwinMode(TWIN_MODES.ESTIMATE);
      }
    } catch (_) { /* ignore */ }
  }
}

/**
 * Publish the preset the lab actually resolved.
 *
 * The query string alone is not the answer: LabConfig resolves `?heronLayout=`
 * over a share link and the remembered `heron-layout`, and a window override
 * sits under all three. Consumers that cannot reach the session —
 * `parseHeronLayoutPreset()`, and the `heronVessels` CAD prop, whose GLB is
 * baked for `classic` only — read this instead, so the prop cannot disagree
 * with the geometry on screen.
 */
function publishHeronLayoutPreset(presetName: string): void {
  if (typeof window === 'undefined') return;
  window.HERON_LAYOUT_PRESET = presetName;
}

function applyResolvedHeronLayout(session: LabSession): void {
  session.heronLayout = getHeronLayout(session.heronLayoutPreset as HeronLayoutPresetId);
}

/** Devices with a C++ plant mode (catalog `wasmMode`). */
function isWasmPlantModeSafe(id: string): boolean {
  return (WASM_DEVICE_IDS as readonly string[]).includes(id);
}
