/**
 * TelemetryHub — single writable multi-device telemetry state.
 *
 * Authority:
 *   - SEG plant (drive, RPM, V/I/P, B-field display): segOperator
 *   - Heron / Kelvin / Solar / etc. physics: written each frame by renderers
 *   - Derived scientific fields (torque, energy density, particle flux): optional
 *
 * UI (operator panel, scientific gauges, footers) must **subscribe** — they do
 * not dig into MultiDeviceVisualizer / WebGL2 internals for live values.
 *
 * Both WebGPU and WebGL2 call {@link TelemetryHub#publishFrame} once per frame
 * after physics steps so dashboard numbers stay non-zero on either path.
 */

import { segOperator, SEG_SPEC } from './seg-operator-state';
import { ValidatedConstants } from './ValidatedConstants';
import { getAllSimDeviceIds } from './devices/device-registry.js';
import { TelemetrySampler } from './telemetry/telemetry-sampler';
import type { DevicePhysicsState } from './renderers/shared/device-physics';
import type {
  DeviceTelemetrySnap,
  PublishFrameEnergyNetwork,
  PublishFrameFieldNetwork,
  PublishFrameChargeNetwork,
  PublishFrameHardwareTwin,
  PublishFrameScientific,
  ScientificTelemetry,
  SegOperatorTelemetry,
  TelemetryMeta,
  TelemetrySnapshot,
  TelemetrySubscriber
} from './telemetry/types';

export type {
  DeviceTelemetrySnap,
  HardwareShadowResidual,
  HardwareTwinTelemetry,
  PublishFrameEnergyNetwork,
  PublishFrameFieldNetwork,
  PublishFrameChargeNetwork,
  PublishFrameHardwareTwin,
  PublishFrameScientific,
  ScientificTelemetry,
  SegOperatorTelemetry,
  TelemetryMeta,
  TelemetryMetaEntry,
  TelemetrySnapshot,
  TelemetrySubscriber
} from './telemetry/types';

export const TELEMETRY_META: TelemetryMeta = {
  B_surface: {
    value: SEG_SPEC.B_SURFACE_T,
    unit: 'T',
    uncertainty: ValidatedConstants.SEG_PHYSICS.B_FIELD_SURFACE?.uncertainty ?? 0.05,
    isValidated: ValidatedConstants.SEG_PHYSICS.B_FIELD_SURFACE?.isValidated ?? true,
    source: 'ValidatedConstants / scientific-data'
  },
  energyDensity_surface: {
    value: ValidatedConstants.SEG_PHYSICS.ENERGY_DENSITY_SURFACE?.value
      ?? SEG_SPEC.ENERGY_DENSITY_SURFACE_JM3,
    unit: 'J/m³',
    uncertainty: ValidatedConstants.SEG_PHYSICS.ENERGY_DENSITY_SURFACE?.uncertainty ?? 0.02,
    isValidated: ValidatedConstants.SEG_PHYSICS.ENERGY_DENSITY_SURFACE?.isValidated ?? true,
    source: 'ValidatedConstants'
  },
  torque_inner: {
    value: ValidatedConstants.SEG_PHYSICS.INNER_RING_TORQUE?.value ?? 0,
    unit: 'N·m',
    uncertainty: ValidatedConstants.SEG_PHYSICS.INNER_RING_TORQUE?.uncertainty ?? 0.1,
    isValidated: false,
    source: 'fallback-physics ringTorque'
  },
  torque_middle: {
    value: ValidatedConstants.SEG_PHYSICS.RING_TORQUE?.value ?? 0,
    unit: 'N·m',
    uncertainty: ValidatedConstants.SEG_PHYSICS.RING_TORQUE?.uncertainty ?? 0.1,
    isValidated: false,
    source: 'fallback-physics ringTorque'
  },
  torque_outer: {
    value: ValidatedConstants.SEG_PHYSICS.OUTER_RING_TORQUE?.value ?? 0,
    unit: 'N·m',
    uncertainty: ValidatedConstants.SEG_PHYSICS.OUTER_RING_TORQUE?.uncertainty ?? 0.1,
    isValidated: false,
    source: 'fallback-physics ringTorque'
  }
};

export interface PublishFrameOpts {
  dt?: number;
  view?: string;
  renderer?: 'webgpu' | 'webgl2' | string;
  devicePhysics?: Record<string, Partial<DevicePhysicsState> | null | undefined>;
  scientific?: PublishFrameScientific;
  segTelemetry?: SegOperatorTelemetry;
  energyNetwork?: PublishFrameEnergyNetwork | null;
  fieldNetwork?: PublishFrameFieldNetwork | null;
  chargeNetwork?: PublishFrameChargeNetwork | null;
  hardwareTwin?: PublishFrameHardwareTwin | null;
  /** Live render loop vs replay player. Replay frames skip the sampler. */
  source?: 'live' | 'replay';
  simTimeS?: number;
  replayMeta?: { t: number; duration: number; filename: string };
}

export interface DevicePhysicsSource {
  physicsState?: Partial<DevicePhysicsState>;
  physics?: Partial<DevicePhysicsState>;
  batteryCharge?: number;
}

function emptyDeviceSnap(id: string): DeviceTelemetrySnap {
  return {
    id,
    energyLevel: 0,
    segOmega: 0,
    corona: 0,
    heronHead: 0,
    heronHeadMax: 0,
    heronVExit: 0,
    heronFlowRateLmin: 0,
    heronPressureKPa: 0,
    heronJetIdealM: 0,
    heronJetHeightM: 0,
    kelvinV: 0,
    kelvinVoltageN: 0,
    kelvinVbreak: 0,
    kelvinSparkTimer: 0,
    kelvinE: 0,
    kelvinLandedShare: 1,
    batteryCharge: 0.5,
    maglevGapMm: 0,
    maglevFieldT: 0,
    maglevLiftN: 0,
    maglevRpm: 0,
    homopolarRpm: 0,
    homopolarEmfV: 0,
    homopolarCurrentA: 0,
    homopolarFieldT: 0,
    halbachSegmentCount: 0,
    halbachMagAngleDeg: 0,
    halbachPeakBT: 0,
    halbachPeriodM: 0,
    halbachDipoleForceN: 0,
    pulseCoilCurrentA: 0,
    pulseCoilVCap: 0,
    pulseCoilBPeakT: 0,
    pulseCoilArmatureMm: 0,
    peltierHotK: 0,
    peltierColdK: 0,
    peltierDeltaT: 0,
    peltierVoltage: 0,
    peltierCurrent: 0,
    peltierPowerW: 0,
    peltierCOP: 0,
    peltierQcW: 0,
    peltierQhW: 0,
    mhdFlowU: 0,
    mhdBFieldT: 0,
    mhdHartmann: 0,
    mhdVoltage: 0,
    mhdCurrent: 0,
    mhdPowerW: 0,
    transformerVp: 0,
    transformerVs: 0,
    transformerIpA: 0,
    transformerIsA: 0,
    transformerK: 0,
    transformerFluxN: 0,
    vdgVoltage: 0,
    vdgBeltMps: 0,
    vdgChargeC: 0,
    vdgSparkHz: 0,
    hallVoltage: 0,
    hallCurrent: 0,
    hallFieldT: 0,
    hallCoeff: 0,
    lorentzSledVms: 0,
    lorentzCurrentA: 0,
    lorentzFieldT: 0,
    lorentzForceN: 0,
    lorentzPositionM: 0,
    ringHeightM: 0,
    ringCurrentA: 0,
    ringPrimaryIA: 0,
    ringForceN: 0,
    ringCouplingK: 0,
    dropTubeVMps: 0,
    dropTubeTerminalVMps: 0,
    dropTubeDragN: 0,
    dropTubeEddyIA: 0,
    dropTubeDepthM: 0,
    homeSolarPvW: 0,
    homeSolarSoc: 0,
    homeSolarBatteryV: 0,
    homeSolarBatteryA: 0,
    homeSolarLoadW: 0,
    homeSolarGridW: 0,
    homeSolarEfficiency: 0,
    homeSolarYieldKwh: 0,
    homeSolarForecastKwh: 0,
    homeSolarScooterW: 0,
    homeSolarDay: 0,
    homeSolarHour: 0,
    homeLedgerPvHouseKwh: 0,
    homeLedgerPvBatteryKwh: 0,
    homeLedgerPvGridKwh: 0,
    homeLedgerPvScooterKwh: 0,
    homeLedgerBatteryHouseKwh: 0,
    homeLedgerBatteryScooterKwh: 0,
    homeLedgerGridHouseKwh: 0,
    homeLedgerGridScooterKwh: 0,
    scooterSpeedKmh: 0,
    scooterSoc: 0,
    scooterBatteryV: 0,
    scooterBatteryA: 0,
    scooterBatteryTempC: 0,
    scooterMotorW: 0,
    scooterRegenW: 0,
    scooterSolarW: 0,
    scooterAuxW: 0,
    scooterBrakeHeatW: 0,
    scooterRecoveredWh: 0,
    scooterWhPerKm: 0,
    scooterRegenEff: 0,
    scooterChargerW: 0,
    scooterTripMode: 0,
    scooterRouteM: 0,
    scooterLedgerChargerKwh: 0,
    scooterLedgerDeckKwh: 0,
    scooterLedgerGeneratorKwh: 0,
    scooterLedgerRegenKwh: 0,
    scooterLedgerRoadKwh: 0,
    scooterLedgerHeatKwh: 0,
    scooterLedgerKm: 0,
    scooterChallenge: 0,
    powerInW: 0,
    powerOutW: 0,
    efficiency: 0
  };
}

function snapFromPhysics(
  id: string,
  physics: Partial<DevicePhysicsState> | null | undefined
): DeviceTelemetrySnap {
  if (!physics) return emptyDeviceSnap(id);
  return {
    id,
    energyLevel: physics.energyLevel ?? 0,
    segOmega: physics.segOmega ?? 0,
    corona: physics.corona ?? 0,
    heronHead: physics.heronHead ?? 0,
    heronHeadMax: physics.heronHeadMax ?? 0,
    heronVExit: physics.heronVExit ?? 0,
    heronFlowRateLmin: physics.heronFlowRateLmin ?? 0,
    heronPressureKPa: physics.heronPressureKPa ?? 0,
    heronJetIdealM: physics.heronJetIdealM ?? 0,
    heronJetHeightM: physics.heronJetHeightM ?? 0,
    kelvinV: physics.kelvinV ?? 0,
    kelvinVoltageN: physics.kelvinVoltageN ?? 0,
    kelvinVbreak: physics.kelvinVbreak ?? 0,
    kelvinSparkTimer: physics.kelvinSparkTimer ?? 0,
    kelvinE: physics.kelvinE ?? 0,
    kelvinLandedShare: physics.kelvinLandedShare ?? 1,
    batteryCharge: physics.batteryCharge ?? 0.5,
    maglevGapMm: physics.maglevGapMm ?? 0,
    maglevFieldT: physics.maglevFieldT ?? 0,
    maglevLiftN: physics.maglevLiftN ?? 0,
    maglevRpm: physics.maglevRpm ?? 0,
    homopolarRpm: physics.homopolarRpm ?? 0,
    homopolarEmfV: physics.homopolarEmfV ?? 0,
    homopolarCurrentA: physics.homopolarCurrentA ?? 0,
    homopolarFieldT: physics.homopolarFieldT ?? 0,
    halbachSegmentCount: physics.halbachSegmentCount ?? 0,
    halbachMagAngleDeg: physics.halbachMagAngleDeg ?? 0,
    halbachPeakBT: physics.halbachPeakBT ?? 0,
    halbachPeriodM: physics.halbachPeriodM ?? 0,
    halbachDipoleForceN: physics.halbachDipoleForceN ?? 0,
    pulseCoilCurrentA: physics.pulseCoilCurrentA ?? 0,
    pulseCoilVCap: physics.pulseCoilVCap ?? 0,
    pulseCoilBPeakT: physics.pulseCoilBPeakT ?? 0,
    pulseCoilArmatureMm: physics.pulseCoilArmatureMm ?? 0,
    peltierHotK: physics.peltierHotK ?? 0,
    peltierColdK: physics.peltierColdK ?? 0,
    peltierDeltaT: physics.peltierDeltaT ?? 0,
    peltierVoltage: physics.peltierVoltage ?? 0,
    peltierCurrent: physics.peltierCurrent ?? 0,
    peltierPowerW: physics.peltierPowerW ?? 0,
    peltierCOP: physics.peltierCOP ?? 0,
    peltierQcW: physics.peltierQcW ?? 0,
    peltierQhW: physics.peltierQhW ?? 0,
    mhdFlowU: physics.mhdFlowU ?? 0,
    mhdBFieldT: physics.mhdBFieldT ?? 0,
    mhdHartmann: physics.mhdHartmann ?? 0,
    mhdVoltage: physics.mhdVoltage ?? 0,
    mhdCurrent: physics.mhdCurrent ?? 0,
    mhdPowerW: physics.mhdPowerW ?? 0,
    transformerVp: physics.transformerVp ?? 0,
    transformerVs: physics.transformerVs ?? 0,
    transformerIpA: physics.transformerIpA ?? 0,
    transformerIsA: physics.transformerIsA ?? 0,
    transformerK: physics.transformerK ?? 0,
    transformerFluxN: physics.transformerFluxN ?? 0,
    vdgVoltage: physics.vdgVoltage ?? 0,
    vdgBeltMps: physics.vdgBeltMps ?? 0,
    vdgChargeC: physics.vdgChargeC ?? 0,
    vdgSparkHz: physics.vdgSparkHz ?? 0,
    hallVoltage: physics.hallVoltage ?? 0,
    hallCurrent: physics.hallCurrent ?? 0,
    hallFieldT: physics.hallFieldT ?? 0,
    hallCoeff: physics.hallCoeff ?? 0,
    lorentzSledVms: physics.lorentzSledVms ?? 0,
    lorentzCurrentA: physics.lorentzCurrentA ?? 0,
    lorentzFieldT: physics.lorentzFieldT ?? 0,
    lorentzForceN: physics.lorentzForceN ?? 0,
    lorentzPositionM: physics.lorentzPositionM ?? 0,
    ringHeightM: physics.ringHeightM ?? 0,
    ringCurrentA: physics.ringCurrentA ?? 0,
    ringPrimaryIA: physics.ringPrimaryIA ?? 0,
    ringForceN: physics.ringForceN ?? 0,
    ringCouplingK: physics.ringCouplingK ?? 0,
    dropTubeVMps: physics.dropTubeVMps ?? 0,
    // NaN ("—") for a non-conducting tube: there is no terminal velocity to report.
    dropTubeTerminalVMps: physics.dropTubeTerminalVMps ?? 0,
    dropTubeDragN: physics.dropTubeDragN ?? 0,
    dropTubeEddyIA: physics.dropTubeEddyIA ?? 0,
    dropTubeDepthM: physics.dropTubeDepthM ?? 0,
    homeSolarPvW: physics.homeSolarPvW ?? 0,
    homeSolarSoc: physics.homeSolarSoc ?? 0,
    homeSolarBatteryV: physics.homeSolarBatteryV ?? 0,
    homeSolarBatteryA: physics.homeSolarBatteryA ?? 0,
    homeSolarLoadW: physics.homeSolarLoadW ?? 0,
    homeSolarGridW: physics.homeSolarGridW ?? 0,
    homeSolarEfficiency: physics.homeSolarEfficiency ?? 0,
    homeSolarYieldKwh: physics.homeSolarYieldKwh ?? 0,
    homeSolarForecastKwh: physics.homeSolarForecastKwh ?? 0,
    homeSolarScooterW: physics.homeSolarScooterW ?? 0,
    homeSolarDay: physics.homeSolarDay ?? 0,
    homeSolarHour: physics.homeSolarHour ?? 0,
    homeLedgerPvHouseKwh: physics.homeLedgerPvHouseKwh ?? 0,
    homeLedgerPvBatteryKwh: physics.homeLedgerPvBatteryKwh ?? 0,
    homeLedgerPvGridKwh: physics.homeLedgerPvGridKwh ?? 0,
    homeLedgerPvScooterKwh: physics.homeLedgerPvScooterKwh ?? 0,
    homeLedgerBatteryHouseKwh: physics.homeLedgerBatteryHouseKwh ?? 0,
    homeLedgerBatteryScooterKwh: physics.homeLedgerBatteryScooterKwh ?? 0,
    homeLedgerGridHouseKwh: physics.homeLedgerGridHouseKwh ?? 0,
    homeLedgerGridScooterKwh: physics.homeLedgerGridScooterKwh ?? 0,
    scooterSpeedKmh: physics.scooterSpeedKmh ?? 0,
    scooterSoc: physics.scooterSoc ?? 0,
    scooterBatteryV: physics.scooterBatteryV ?? 0,
    scooterBatteryA: physics.scooterBatteryA ?? 0,
    scooterBatteryTempC: physics.scooterBatteryTempC ?? 0,
    scooterMotorW: physics.scooterMotorW ?? 0,
    scooterRegenW: physics.scooterRegenW ?? 0,
    scooterSolarW: physics.scooterSolarW ?? 0,
    scooterAuxW: physics.scooterAuxW ?? 0,
    scooterBrakeHeatW: physics.scooterBrakeHeatW ?? 0,
    scooterRecoveredWh: physics.scooterRecoveredWh ?? 0,
    scooterWhPerKm: physics.scooterWhPerKm ?? 0,
    scooterRegenEff: physics.scooterRegenEff ?? 0,
    scooterChargerW: physics.scooterChargerW ?? 0,
    scooterTripMode: physics.scooterTripMode ?? 0,
    scooterRouteM: physics.scooterRouteM ?? 0,
    scooterLedgerChargerKwh: physics.scooterLedgerChargerKwh ?? 0,
    scooterLedgerDeckKwh: physics.scooterLedgerDeckKwh ?? 0,
    scooterLedgerGeneratorKwh: physics.scooterLedgerGeneratorKwh ?? 0,
    scooterLedgerRegenKwh: physics.scooterLedgerRegenKwh ?? 0,
    scooterLedgerRoadKwh: physics.scooterLedgerRoadKwh ?? 0,
    scooterLedgerHeatKwh: physics.scooterLedgerHeatKwh ?? 0,
    scooterLedgerKm: physics.scooterLedgerKm ?? 0,
    scooterChallenge: physics.scooterChallenge ?? 0,
    powerInW: 0,
    powerOutW: 0,
    efficiency: 0
  };
}

export class TelemetryHub {
  private _listeners = new Set<TelemetrySubscriber>();
  private _frameId = 0;
  private _snapshot: TelemetrySnapshot;
  sampler: TelemetrySampler;
  private _simTimeS = 0;
  private _replayActive = false;

  constructor() {
    this._snapshot = this._blankSnapshot();
    this.sampler = new TelemetrySampler({ sampleHz: 10, maxDurationSec: 120 });
  }

  private _blankSnapshot(): TelemetrySnapshot {
    return {
      frameId: 0,
      timeMs: 0,
      dt: 0,
      simTimeS: 0,
      view: 'overview',
      renderer: null,
      seg: null,
      devices: Object.fromEntries(
        getAllSimDeviceIds().map((id) => [id, emptyDeviceSnap(id)])
      ),
      scientific: {
        particleFlux: 0,
        maxFieldMagnitude: 0,
        avgEnergyDensity: 0,
        innerRingTorque: 0,
        middleRingTorque: 0,
        outerRingTorque: 0
      },
      energyNetwork: null,
      fieldNetwork: null,
      chargeNetwork: null,
      hardwareTwin: null,
      meta: TELEMETRY_META,
      replay: null
    };
  }

  /**
   * Publish one simulation frame. Call after physics steps on either renderer.
   */
  isReplayMode(): boolean {
    return this._replayActive;
  }

  setReplayMode(active: boolean): void {
    this._replayActive = !!active;
    if (this._replayActive && this.sampler.recording) {
      this.sampler.stop();
    }
    if (!this._replayActive && this._snapshot.replay) {
      this._snapshot = { ...this._snapshot, replay: null };
    }
  }

  publishFrame(opts: PublishFrameOpts = {}): TelemetrySnapshot {
    const source = opts.source ?? 'live';
    if (this._replayActive && source !== 'replay') {
      return this._snapshot;
    }

    const dt = opts.dt ?? 0.016;
    this._frameId += 1;
    if (source === 'replay' && opts.simTimeS != null) {
      this._simTimeS = opts.simTimeS;
    } else {
      this._simTimeS += dt;
    }

    const segTelemetry = opts.segTelemetry || segOperator.computeTelemetry(dt);

    const devices = { ...this._snapshot.devices };
    if (opts.devicePhysics) {
      for (const [id, phys] of Object.entries(opts.devicePhysics)) {
        devices[id] = snapFromPhysics(id, phys);
      }
    }

    const netIn = opts.energyNetwork;
    if (netIn?.devices) {
      for (const [id, power] of Object.entries(netIn.devices)) {
        const base = devices[id] || emptyDeviceSnap(id);
        devices[id] = {
          ...base,
          powerInW: power.powerInW,
          powerOutW: power.powerOutW,
          efficiency: power.efficiency
        };
      }
    }
    // Always mirror live SEG plant into devices.seg
    devices.seg = snapFromPhysics('seg', {
      ...devices.seg,
      segOmega: segOperator.physics.segOmega,
      corona: segOperator.physics.corona,
      energyLevel: segOperator.physics.segOmega,
      magneticFieldStrength: segOperator.magneticFieldStrength
    });

    const sciIn = opts.scientific || {};
    const scientific: ScientificTelemetry = {
      particleFlux: sciIn.particleFlux ?? this._snapshot.scientific.particleFlux,
      maxFieldMagnitude: sciIn.maxFieldMagnitude
        ?? (segTelemetry.fieldSim || TELEMETRY_META.B_surface.value * segOperator.physics.segOmega),
      avgEnergyDensity: sciIn.avgEnergyDensity
        ?? (TELEMETRY_META.energyDensity_surface.value
          * Math.min(1, Math.max(0, segOperator.physics.segOmega))),
      innerRingTorque: sciIn.innerRingTorque
        ?? (TELEMETRY_META.torque_inner.value * segOperator.physics.segOmega),
      // Every ring has rollers: the same dipole estimate, at its own radius.
      middleRingTorque: sciIn.middleRingTorque
        ?? (TELEMETRY_META.torque_middle.value * segOperator.physics.segOmega),
      outerRingTorque: sciIn.outerRingTorque
        ?? (TELEMETRY_META.torque_outer.value * segOperator.physics.segOmega),
      labEnergySum: sciIn.labEnergySum ?? this._snapshot.scientific.labEnergySum ?? 0,
      labEnergyRms: sciIn.labEnergyRms ?? this._snapshot.scientific.labEnergyRms ?? 0,
      choresBackend: sciIn.choresBackend ?? this._snapshot.scientific.choresBackend
    };

    this._snapshot = {
      frameId: this._frameId,
      timeMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      dt,
      simTimeS: this._simTimeS,
      view: opts.view || this._snapshot.view || 'overview',
      renderer: opts.renderer ?? this._snapshot.renderer,
      seg: segTelemetry,
      devices,
      scientific,
      energyNetwork: netIn
        ? {
            couplingEnabled: netIn.couplingEnabled,
            labBudgetW: netIn.labBudgetW,
            totalAllocatedW: netIn.totalAllocatedW,
            residualW: netIn.residualW
          }
        : this._snapshot.energyNetwork,
      fieldNetwork: opts.fieldNetwork !== undefined
        ? opts.fieldNetwork
        : this._snapshot.fieldNetwork,
      chargeNetwork: opts.chargeNetwork !== undefined
        ? opts.chargeNetwork
        : this._snapshot.chargeNetwork,
      hardwareTwin: opts.hardwareTwin !== undefined
        ? opts.hardwareTwin
        : this._snapshot.hardwareTwin,
      meta: TELEMETRY_META,
      replay: source === 'replay' && opts.replayMeta
        ? { active: true, ...opts.replayMeta }
        : null
    };

    if (source !== 'replay') {
      this.sampler.setLoadOhm(segOperator.loadResistance ?? 100);
      this.sampler.onFrame(this._snapshot, dt);
    }

    this._notify();
    return this._snapshot;
  }

  /** Integrated simulation time (seconds) — advances with publishFrame dt. */
  getSimTimeS(): number {
    return this._simTimeS;
  }

  resetSimClock(): void {
    this._simTimeS = 0;
    this.sampler.clear();
  }

  /** Put the session clock back to a plant snapshot's `t` (#224 §2). */
  setSimTimeS(t: number): void {
    if (Number.isFinite(t) && t >= 0) this._simTimeS = t;
  }

  /** Record telemetry for N seconds of simulation time. */
  startRecording(durationSec = 10, sampleHz?: number): void {
    if (sampleHz != null) this.sampler.setSampleHz(sampleHz);
    this.sampler.start(durationSec);
  }

  stopRecording(): void {
    this.sampler.stop();
  }

  getRecordedRows(): Record<string, number | string>[] {
    return this.sampler.getRows();
  }

  isRecording(): boolean {
    return this.sampler.recording;
  }

  /** Latest immutable-ish snapshot (do not mutate). */
  getSnapshot(): TelemetrySnapshot {
    return this._snapshot;
  }

  getSeg(): SegOperatorTelemetry | null {
    return this._snapshot.seg;
  }

  getDevice(id: string): DeviceTelemetrySnap {
    return this._snapshot.devices[id] || emptyDeviceSnap(id);
  }

  subscribe(fn: TelemetrySubscriber, opts: { immediate?: boolean } = {}): () => void {
    if (typeof fn !== 'function') return () => {};
    this._listeners.add(fn);
    if (opts.immediate !== false && this._snapshot.seg) {
      try { fn(this._snapshot); } catch (e) { console.warn('[TelemetryHub] subscriber error', e); }
    }
    return () => this._listeners.delete(fn);
  }

  private _notify(): void {
    for (const fn of this._listeners) {
      try {
        fn(this._snapshot);
      } catch (e) {
        console.warn('[TelemetryHub] subscriber error', e);
      }
    }
  }

  /**
   * Helper: collect physics maps from multi-device devices (WebGPU DeviceInstance
   * or WebGL2DeviceState).
   */
  static collectDevicePhysics(
    devices: Record<string, DevicePhysicsSource> | null | undefined
  ): Record<string, Partial<DevicePhysicsState>> {
    const out: Record<string, Partial<DevicePhysicsState>> = {};
    if (!devices) return out;
    for (const [id, d] of Object.entries(devices)) {
      const phys = d.physicsState || d.physics || null;
      if (!phys) continue;
      // WebGPU solar stores battery on uniform manager; merge if needed
      if (id === 'solar' && typeof d.batteryCharge === 'number') {
        out[id] = { ...phys, batteryCharge: d.batteryCharge };
      } else {
        out[id] = phys;
      }
    }
    return out;
  }
}

/** App-wide singleton */
export const telemetryHub = new TelemetryHub();

if (typeof window !== 'undefined') {
  window.telemetryHub = telemetryHub;
}
