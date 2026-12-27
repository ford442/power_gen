/**
 * Per-device CPU physics state shared between renderers.
 * Mirrors per-device physics state from device-instance energy proxies.
 */

import { ValidatedConstants } from '../../ValidatedConstants';
import { PHYSICAL_CONSTANTS } from '../../../generated/physics-constants';
import { extendPhysicsState, getDeviceModeIndex, stepPluginPhysics } from '../../devices/device-registry.js';
import {
  computeHeronHydraulics,
  getHeronLayout,
  HERON_LAYOUT_PRESETS
} from '../../heron-layout';
import type { HomeMobilityPhysicsExtension } from './home-mobility-state';

/** Heron layout fields used by the hydraulic step. */
export interface HeronLayout {
  id: string;
  headMaxM: number;
  pumpRate?: number;
  drainCoeff?: number;
  dischargeCoeff?: number;
  pipeLengthM: number;
  pipeDiameterM: number;
  roughness?: number;
  nozzleDiameterM?: number;
}

/** Core plant state shared by built-in devices. */
export interface BaseDevicePhysicsState {
  deviceId: string;
  /**
   * Wired into the Circuit Lab (#256): the circuit host steps this device's
   * electrical state and writes its telemetry, so its own plant must not.
   */
  _circuitOwned?: boolean;
  /** Linked by a session bus (ADR-0023): the session steps it; a backend's own batch is ignored. */
  _busOwned?: boolean;
  segOmega: number;
  corona: number;
  heronHead: number;
  heronVExit: number;
  heronHeadMax: number;
  heronLayoutId: string;
  heronFlowRateLmin: number;
  heronPressureKPa: number;
  heronReynolds: number;
  /** v²/2g for the current exit speed, m: how high a jet leaving at heronVExit rises with no losses in flight. */
  heronJetIdealM: number;
  /**
   * Height of the simulated jet above the nozzle, m, read back from the
   * liquid solver. 0 when no liquid solver is running (WebGL2, `fluid=off`,
   * headless plants): 0 means "not measured", not "no jet".
   */
  heronJetHeightM: number;
  kelvinV: number;
  kelvinSparkTimer: number;
  kelvinSparkDur: number;
  kelvinVbreak: number;
  kelvinE: number;
  kelvinVoltageN: number;
  /**
   * Seed potential (V) at the Kelvin inductor rings, written by `ChargeNetwork`
   * under `?chargeCoupling=1` from the Van de Graaff sphere voltage. `null` /
   * undefined (the default) is the isolated bench. Simulated estimate — ADR-0013.
   */
  kelvinSeedCoupledV?: number | null;
  /**
   * Share of the droplets' charge that reaches the collectors, 0..1, as the
   * liquid picture measures it (docs/FLUIDS.md → Kelvin). null / absent = not
   * measured: the plant assumes everything lands, as it always did.
   */
  kelvinCollectionEff?: number | null;
  /** The share the plant was charged with on its last step: `kelvinCollectionEff`, or 1 while not measured. */
  kelvinLandedShare: number;
  batteryCharge: number;
  rollerHeft: number;
  solarN2: number;
  energyLevel: number;
  magneticFieldStrength: number;
}

/** Quanta maglev plugin extension fields. */
export interface MaglevPhysicsExtension {
  maglevGap?: number;
  maglevGapVel?: number;
  maglevGapMm?: number;
  maglevFieldT?: number;
  maglevLiftN?: number;
  maglevRpm?: number;
}

/** Quanta homopolar plugin extension fields. */
export interface HomopolarPhysicsExtension {
  homopolarRpm?: number;
  homopolarEmfV?: number;
  homopolarCurrentA?: number;
  homopolarFieldT?: number;
  /** Adaptive-integrator carry-over (core/integrate.h StepperState): next step, s. */
  homopolarStepH?: number;
  homopolarStepErrOld?: number;
  homopolarAngle?: number;
  homopolarOmega?: number;
  homopolarCurrent?: number;
}

/** Quanta Halbach field visualizer extension fields. */
export interface HalbachVizPhysicsExtension {
  halbachSegmentCount?: number;
  /** Pinned N from the catalog setpoint slider or a `#lab=…;hseg=N` link; null/undefined = drive-swept. */
  halbachSegmentSetpoint?: number | null;
  halbachMagAngleDeg?: number;
  /** Set once from `?halbachLinear=1` at creation, or by a `#lab=…;hlin=1` link. */
  halbachLayout?: 'ring' | 'linear';
  halbachPeakBT?: number;
  halbachPeriodM?: number;
  halbachDipoleForceN?: number;
  halbachFieldLines?: Float32Array[] | null;
  halbachHeatmap?: Float32Array | null;
}

/** Quanta pulse-coil / pulsed electromagnet extension fields. */
export interface PulseCoilPhysicsExtension {
  pulseCoilVCap?: number;
  /** Bank charge target (V) from the catalog setpoint slider; null/undefined = drive × V_max. */
  pulseCoilChargeSetpointV?: number | null;
  pulseCoilCurrent?: number;
  pulseCoilCurrentA?: number;
  pulseCoilBPeakT?: number;
  pulseCoilArmatureM?: number;
  pulseCoilArmatureMm?: number;
  pulseCoilArmatureVel?: number;
  pulseCoilPulseT?: number;
  pulseCoilFiring?: boolean;
  /** Latched peak |I| so short discharge spikes stay readable in telemetry. */
  pulseCoilPeakIA?: number;
  /** Oscilloscope-style discharge trace ring buffers (last ~128 samples). */
  pulseCoilHistI?: Float32Array;
  pulseCoilHistV?: Float32Array;
  pulseCoilHistIdx?: number;
  /** Set by render-loop when C++ WASM owns maglev/homopolar plant this frame. */
  _wasmPlantActive?: boolean;
}

/**
 * Thermoelectric cooler with a resolved leg (WASM or JS fallback) —
 * devices/core/peltier-plant.ts, cpp/src/plant/peltier_plant.h.
 */
export interface PeltierPhysicsExtension {
  /**
   * Temperatures, K, cold end → hot end: [0] cold block, [1] cold plate,
   * [2 … 25] the 24 leg cells, [26] hot plate, [27] heat sink.
   */
  peltierNodesK?: number[];
  /** Setpoint: heat fed into the cold block, W. */
  peltierLoadW?: number;
  /** Setpoint: current direction, +1 cools the block, −1 reverses. */
  peltierPolarity?: number;
  /** Hot plate (sink side), K. */
  peltierHotK?: number;
  /** Cold plate (load side), K. */
  peltierColdK?: number;
  /** peltierHotK − peltierColdK; negative with the current reversed. */
  peltierDeltaT?: number;
  /** Terminal voltage, Seebeck EMF + I·R. */
  peltierVoltage?: number;
  /** Signed drive current, A. */
  peltierCurrent?: number;
  /** Electrical input I·V, W. */
  peltierPowerW?: number;
  /** Cooling COP, peltierQcW / peltierPowerW. */
  peltierCOP?: number;
  /** Heat pumped out of the cold plate, W. */
  peltierQcW?: number;
  /** Heat delivered to the hot plate, W. */
  peltierQhW?: number;
  /** Adaptive-integrator carry-over (renderers/shared/integrate.ts StepperState). */
  peltierStepH?: number;
  peltierStepErrOld?: number;
  /**
   * Air-parcel drift beside the sink / the block and the scene time it was
   * advanced to — devices/core/peltier-air.ts. View state, not plant state.
   */
  _peltierAirSink?: number;
  _peltierAirBlock?: number;
  _peltierAirClock?: number;
  _wasmPlantActive?: boolean;
}

/** Core MHD Hartmann channel fields (WASM or JS fallback). */
export interface MhdPhysicsExtension {
  mhdFlowU?: number;
  mhdBFieldT?: number;
  mhdHartmann?: number;
  mhdVoltage?: number;
  mhdCurrent?: number;
  mhdPowerW?: number;
  _wasmPlantActive?: boolean;
  /**
   * Parcel travel for the picture: centre-line transits (fractional part) and
   * the scene time it was last advanced to — devices/core/mhd-parcels.ts.
   * View state, not plant state: no catalog key, not snapshotted.
   */
  _mhdTravel?: number;
  _mhdTravelClock?: number;
}

/** Quanta mutual-induction / transformer classroom demo. */
export interface TransformerPhysicsExtension {
  transformerPhase?: number;
  transformerLeakage?: boolean;
  transformerVp?: number;
  transformerVs?: number;
  transformerIpA?: number;
  transformerIsA?: number;
  transformerK?: number;
  transformerFluxN?: number;
  transformerTurnsRatio?: number;
  _wasmPlantActive?: boolean;
}

/** Quanta Van de Graaff classroom demo (belt charge transport, sphere V, spark gap). */
export interface VdgPhysicsExtension {
  vdgVoltage?: number;
  vdgBeltMps?: number;
  vdgChargeC?: number;
  vdgSparkHz?: number;
  /** Internal: decaying spark timer and rolling spark-rate accumulator. */
  vdgSparkTimer?: number;
  vdgSparkAccum?: number;
  vdgSparkWindowT?: number;
  _wasmPlantActive?: boolean;
}

/** Quanta Hall-effect sensor bench classroom demo. */
export interface HallPhysicsExtension {
  hallVoltage?: number;
  hallCurrent?: number;
  hallFieldT?: number;
  hallCoeff?: number;
  /** 'semiconductor' (default, larger V_H) or 'metal' (much smaller V_H). */
  hallCarrierType?: 'semiconductor' | 'metal';
  /**
   * Coupled B setpoint (T) written by `FieldNetwork` under `?fieldCoupling=1`.
   * `null`/undefined (the default) leaves the bench on its own drive-derived B.
   * Simulated estimate from `halbach-viz`, not a metrology reading — ADR-0011.
   */
  hallFieldCoupledT?: number | null;
  _wasmPlantActive?: boolean;
}

/**
 * Quanta Lorentz rail-sled classroom demo (R–L drive loop + back-EMF +
 * `F = I ℓ × B` on a sliding armature). Educational model, not a railgun
 * design tool — no projectile or ballistics state exists here.
 */
export interface LorentzSledPhysicsExtension {
  /** Sled speed along the rails, m/s. */
  lorentzSledVms?: number;
  /** Armature / loop current, A. */
  lorentzCurrentA?: number;
  /**
   * Bench field B in effect this substep, T. Equal to `lorentzFieldLocalT`
   * unless `?fieldCoupling=1` is on, in which case `FieldNetwork` overwrites it
   * with the clamped `mhd` channel estimate (ADR-0011).
   */
  lorentzFieldT?: number;
  /** Local bench-slider setpoint, T — restored verbatim when coupling is off. */
  lorentzFieldLocalT?: number;
  /** Lorentz force on the armature, N. */
  lorentzForceN?: number;
  /** Position along the rails, m (wraps at LORENTZ.railLengthM). */
  lorentzPositionM?: number;

  // ── Thomson jumping ring (devices/quanta/jumping-ring.ts) ──
  /** Ring height above the core shoulder, m (0 = resting, clamped at poleHeightM). */
  ringHeightM?: number;
  /** Induced current in the shorted ring, A — the current doing the lifting. */
  ringCurrentA?: number;
  /** AC primary winding current, A. */
  ringPrimaryIA?: number;
  /** Net magnetic force on the ring, N (I_p·I_r·dM/dh). */
  ringForceN?: number;
  /** Coupling k(h) = k0·exp(−h/λ) — falls as the ring rises. */
  ringCouplingK?: number;
  /** Ring vertical velocity, m/s (ODE state, not a catalog telemetry key). */
  ringVelocityMps?: number;
  /** Mains drive phase ωt, rad, wrapped to one period (ODE state). */
  ringPhase?: number;
  /** Adaptive-integrator carry-over (core/integrate.h StepperState): next step, s. */
  ringStepH?: number;
  ringStepErrOld?: number;
  /**
   * Bench / golden override of a shared-integrator plant's catalog method
   * (generated/plant-ode.ts). Not saved in snapshots; absent = catalog.
   */
  integratorOverride?: 'euler' | 'rk4' | 'dopri5' | 'ros23';
  _wasmPlantActive?: boolean;
}

/**
 * Quanta Lenz drop tube (devices/quanta/drop-tube.ts) — a magnet falling
 * through a conducting tube, braked by the eddy currents it induces. JS-only
 * plant (no wasmMode); a point dipole in a thin-walled tube, not a FEM model.
 */
export interface DropTubePhysicsExtension {
  /** Magnet centre below the tube mouth, m (negative above it, in the release clamp). */
  dropTubeDepthM?: number;
  /** Downward magnet speed, m/s. */
  dropTubeVMps?: number;
  /** Algebraic terminal velocity m·g/k for the σ in effect, m/s; NaN when σ = 0 (none exists). */
  dropTubeTerminalVMps?: number;
  /** Eddy drag on the magnet, N (k·f(depth)·v). */
  dropTubeDragN?: number;
  /** Eddy-current loop in the wall just ahead of the magnet, A. */
  dropTubeEddyIA?: number;
  /** The opposite-handed loop just behind it, A (visuals; not a catalog key). */
  dropTubeEddyTrailIA?: number;
  /** Fraction of the infinite-tube drag at this depth — the end taper, 0..1. */
  dropTubeInTube?: number;
  /** Wall conductivity in effect, MS/m (the setpoint slider's live value). */
  dropTubeSigmaMSm?: number;
  /** Pinned σ (MS/m) from the catalog setpoint slider; null/NaN = the catalog copper tube. */
  dropTubeSigmaSetpointMSm?: number | null;
  /** 0 held in the release clamp · 1 falling · 2 resting on the catch pad. */
  dropTubeStage?: number;
  /** Release-clamp depth for the current drive, m (negative: above the mouth). */
  dropTubeClampDepthM?: number;
  /** Seconds spent in the current held / landed stage. */
  dropTubeTimerS?: number;
}

/**
 * Home solar + battery (devices/quanta/home-solar.ts) — residential PV,
 * inverter, LFP pack, household load and grid. JS-only energy balance.
 */
export interface HomeSolarPhysicsExtension {
  /** Simulated time of day, h (0..24). */
  homeSolarHour?: number;
  /** Battery state of charge, 0..1. */
  homeSolarSoc?: number;
  /** Pinned household load, W (catalog setpoint); null = the daily profile. */
  homeSolarLoadSetpointW?: number | null;
  /** Sky clarity in effect, 0..1 (drive slider). */
  homeSolarClarity?: number;
  /** Plane-of-array irradiance, W/m². */
  homeSolarIrradianceWm2?: number;
  /** PV output after the inverter, W. */
  homeSolarPvW?: number;
  /** Household demand, W. */
  homeSolarLoadW?: number;
  /** Battery power at the bus, W (+ charging, − discharging). */
  homeSolarBatteryW?: number;
  /** Grid power, W (+ import, − export). */
  homeSolarGridW?: number;
  /** Pack terminal voltage, V. */
  homeSolarBatteryV?: number;
  /** Pack current, A (+ charging). */
  homeSolarBatteryA?: number;
  /** PV AC output / irradiance on the array area, 0..1. */
  homeSolarEfficiency?: number;
  /** AC energy produced since midnight, kWh. */
  homeSolarYieldKwh?: number;
  /** Clear-sky × clarity forecast for the whole day, kWh. */
  homeSolarForecastKwh?: number;
}

/**
 * E-scooter (devices/quanta/e-scooter*.ts) — hub motor with regen, NMC pack,
 * deck solar and one optional extra generator. JS-only, real time.
 */
export interface ScooterPhysicsExtension {
  /** Ground speed, m/s / km/h. */
  scooterSpeedMps?: number;
  scooterSpeedKmh?: number;
  /** Battery state of charge, 0..1. */
  scooterSoc?: number;
  /** Position in the Auto ride loop, s. */
  scooterCycleS?: number;
  /** Pinned rider command (−1 brake … +1 throttle); null = the Auto ride. */
  scooterRiderSetpoint?: number | null;
  /** Pinned irradiance, W/m²; null = Auto (clear sky). */
  scooterSunSetpointWm2?: number | null;
  /** Pinned extra generator (SCOOTER_GENERATORS index); null = none. */
  scooterGeneratorSetpoint?: number | null;
  /** Generator in effect (index). */
  scooterGeneratorIndex?: number;
  /** Rider command in effect, −1..1. */
  scooterRiderCmd?: number;
  /** Road grade, % (+ uphill). */
  scooterGradePct?: number;
  /** Irradiance in effect, W/m². */
  scooterIrradianceWm2?: number;
  /** Pack terminal voltage, V. */
  scooterBatteryV?: number;
  /** Pack current, A (+ charging). */
  scooterBatteryA?: number;
  /** Pack power, W (+ charging). */
  scooterBatteryW?: number;
  /** Lumped temperatures, °C. */
  scooterBatteryTempC?: number;
  scooterMotorTempC?: number;
  scooterDiscTempC?: number;
  /** Hub phase current, A (+ motoring, − regen). */
  scooterMotorA?: number;
  /** Hub power at the bus, W (+ motoring, − regen). */
  scooterMotorW?: number;
  /** Braking energy reaching the bus (hub + regen wheel), W. */
  scooterRegenW?: number;
  /** Deck solar at the bus, W. */
  scooterSolarW?: number;
  /** Extra generator at the bus, W. */
  scooterAuxW?: number;
  /** Extra generator's drag × speed, W. */
  scooterAuxDragW?: number;
  /** Friction brake heat, W, and force, N. */
  scooterBrakeHeatW?: number;
  scooterFrictionN?: number;
  /** Trip: distance m, net battery Wh out, Wh recovered, brake energy J. */
  scooterDistanceM?: number;
  scooterNetWh?: number;
  scooterRecoveredWh?: number;
  scooterBrakeJ?: number;
  /** Trip consumption, Wh/km (net of everything charged). */
  scooterWhPerKm?: number;
  /** Trip share of braking energy that reached the pack, 0..1. */
  scooterRegenEff?: number;
  /** Range extender running / fuel burned, g. */
  scooterIceOn?: boolean;
  scooterFuelG?: number;
}

/** Full per-device physics plant state (built-in + plugin extensions). */
export type DevicePhysicsState = BaseDevicePhysicsState &
  Partial<MaglevPhysicsExtension> &
  Partial<HomopolarPhysicsExtension> &
  Partial<HalbachVizPhysicsExtension> &
  Partial<PulseCoilPhysicsExtension> &
  Partial<PeltierPhysicsExtension> &
  Partial<MhdPhysicsExtension> &
  Partial<TransformerPhysicsExtension> &
  Partial<VdgPhysicsExtension> &
  Partial<HallPhysicsExtension> &
  Partial<LorentzSledPhysicsExtension> &
  Partial<DropTubePhysicsExtension> &
  Partial<HomeSolarPhysicsExtension> &
  Partial<ScooterPhysicsExtension> &
  HomeMobilityPhysicsExtension;

export interface CreateDevicePhysicsOpts {
  heronLayout?: HeronLayout;
  heronLayoutId?: string;
}

export interface StepDevicePhysicsOpts {
  heronLayout?: HeronLayout;
  /** The caller is the session bus that owns the plant (`_busOwned`). */
  fromBus?: boolean;
}

export function createDevicePhysicsState(
  deviceId: string,
  opts: CreateDevicePhysicsOpts = {}
): DevicePhysicsState {
  const roller = ValidatedConstants.computeRollerInertia();
  const rhoCu = 8960;
  const R = ValidatedConstants.SEG_CONFIG.rollerRadius;
  const h = ValidatedConstants.SEG_CONFIG.rollerHeight;
  const inertiaSolidCu = 0.5 * Math.PI * rhoCu * h * R * R * R * R;
  const gap = 0.02;

  const heronLayout = deviceId === 'heron'
    ? (opts.heronLayout || getHeronLayout(opts.heronLayoutId || HERON_LAYOUT_PRESETS.classic))
    : null;

  const base: BaseDevicePhysicsState = {
    deviceId,
    segOmega: 0,
    corona: 0,
    heronHead: 0,
    heronVExit: 0,
    heronHeadMax: heronLayout?.headMaxM ?? 4.5,
    heronLayoutId: heronLayout?.id ?? HERON_LAYOUT_PRESETS.classic,
    heronFlowRateLmin: 0,
    heronPressureKPa: 0,
    heronReynolds: 0,
    heronJetIdealM: 0,
    heronJetHeightM: 0,
    kelvinV: 0,
    kelvinSparkTimer: 0,
    kelvinSparkDur: 0.18,
    kelvinVbreak: ValidatedConstants.KELVIN_CONSTANTS.E_BREAKDOWN.value * gap,
    kelvinE: 0,
    kelvinVoltageN: 0,
    kelvinLandedShare: 1,
    batteryCharge: deviceId === 'solar' ? 0.5 : 0.5,
    rollerHeft: roller.inertia / inertiaSolidCu,
    solarN2: ValidatedConstants.SILICON_REFRACTIVE_INDEX,
    energyLevel: 0,
    magneticFieldStrength: 0.5
  };
  return extendPhysicsState(deviceId, base) as DevicePhysicsState;
}

/**
 * Coupled seed in effect on a Kelvin plant: the `ChargeNetwork` setpoint,
 * clamped to the bench's own breakdown voltage, or 0 on the isolated bench.
 * Mirrors `SEGSimulator::setKelvinSeedV`.
 */
export function kelvinSeedV(state: Pick<BaseDevicePhysicsState, 'kelvinSeedCoupledV' | 'kelvinVbreak'>): number {
  const v = state.kelvinSeedCoupledV;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 0;
  return Math.min(v, state.kelvinVbreak);
}

/**
 * Collection efficiency in effect on a Kelvin plant: what the liquid measured,
 * clamped to 0..1, or 1 when nothing was. Mirrors
 * `SEGSimulator::setKelvinCollectionEfficiency`.
 */
export function kelvinCollectionEff(state: Pick<BaseDevicePhysicsState, 'kelvinCollectionEff'>): number {
  const v = state.kelvinCollectionEff;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 1;
  return Math.min(v, 1);
}

/**
 * Step a device's JS plant over one frame's session substeps — the `simSteps`
 * and `drive` that `LabSession.stepPlant` returns. Both backends call this for
 * every JS-stepped device, so the JS plants ride the same clock as the
 * operator and the C++ plant: pause (no substeps) stops them, `[` `]` scale
 * them, and a live experiment's cut batch (src/experiments/interpreter.ts
 * `liveBatch`) is exactly what they integrate. The headless experiment bench
 * steps its plants the same way, one substep at a time.
 */
export function stepDevicePhysicsBatch(
  state: DevicePhysicsState,
  simSteps: readonly number[],
  drive: number,
  opts: StepDevicePhysicsOpts = {}
): void {
  if (state._busOwned && !opts.fromBus) return;
  const done = plantStepTap.current?.(state, simSteps, drive, opts);
  for (const dt of simSteps) {
    if (dt > 0) stepDevicePhysics(state, dt, drive, opts);
  }
  done?.();
}

/** Sees each plant batch before it steps; may return a callback for after. */
export type PlantStepTap = (
  state: DevicePhysicsState,
  simSteps: readonly number[],
  drive: number,
  opts: StepDevicePhysicsOpts
) => (() => void) | undefined;

/** The timeline recorder (src/timeline/, a lazy chunk) listens here. */
export const plantStepTap: { current: PlantStepTap | null } = { current: null };

export function stepDevicePhysics(
  state: DevicePhysicsState,
  dt: number,
  drive: number,
  opts: StepDevicePhysicsOpts = {}
): void {
  // A circuit-owned bench is stepped by the circuit host on the same substeps
  // (src/circuit/host.ts); stepping it here too would double-step it.
  if (state._circuitOwned) return;
  if (stepPluginPhysics(state, dt, drive, opts)) return;

  const field = 0.4 + 0.6 * state.magneticFieldStrength;

  if (state.deviceId === 'seg') {
    const tauDrive = drive * field;
    const w = state.segOmega;
    const wArm = 2.5;
    const eddyK = 1.33;
    const visc = 0.05;
    const tScale = 2.5;
    const tauEddy = eddyK * w / (1 + w / wArm) + visc * w;
    state.segOmega = Math.max(0, w + (tauDrive - tauEddy) / (state.rollerHeft * tScale) * dt);
    state.corona = Math.max(0, Math.min(1, (state.segOmega - 0.6) / 0.4)) * field;
    state.energyLevel = state.segOmega;
  } else if (state.deviceId === 'heron') {
    const layout = opts.heronLayout || getHeronLayout(state.heronLayoutId);
    state.heronHeadMax = layout.headMaxM;
    state.heronLayoutId = layout.id;
    const pump = layout.pumpRate ?? 2.2;
    const drain = layout.drainCoeff ?? 0.30;
    state.heronHead = Math.max(0, Math.min(state.heronHeadMax,
      state.heronHead + (pump * drive - drain * state.heronVExit) * dt));
    const hydro = computeHeronHydraulics(state.heronHead, layout);
    state.heronVExit = hydro.vExit;
    state.heronFlowRateLmin = hydro.flowLmin;
    state.heronPressureKPa = hydro.pressureKPa;
    state.heronReynolds = hydro.Re;
    state.heronJetIdealM = (hydro.vExit * hydro.vExit) / (2 * PHYSICAL_CONSTANTS.G);
    const vRef = Math.sqrt(2 * PHYSICAL_CONSTANTS.G * layout.headMaxM) * (layout.dischargeCoeff ?? 0.35);
    state.energyLevel = Math.min(1, state.heronVExit / Math.max(vRef, 0.5));
  } else if (state.deviceId === 'kelvin') {
    const chargeRate = 8000;
    const feedback = 2.0;
    const leak = 0.3;
    // The inductor sees its own terminal voltage plus any coupled seed (ADR-0013);
    // with no water flowing (drive 0) the seed does nothing. Mirrors _stepKelvin.
    const seed = kelvinSeedV(state);
    // Only the charge that lands charges the collectors (1 unless the liquid measured less).
    const landed = kelvinCollectionEff(state);
    state.kelvinLandedShare = landed;
    state.kelvinV += (drive * landed * (chargeRate + feedback * (state.kelvinV + seed)) - leak * state.kelvinV) * dt;
    state.kelvinV = Math.max(0, state.kelvinV);
    if (state.kelvinV >= state.kelvinVbreak && state.kelvinSparkTimer <= 0) {
      state.kelvinV *= 0.02;
      state.kelvinSparkTimer = state.kelvinSparkDur;
    }
    state.kelvinSparkTimer = Math.max(0, state.kelvinSparkTimer - dt);
    state.kelvinVoltageN = Math.max(0, Math.min(1, state.kelvinV / state.kelvinVbreak));
    state.kelvinE = 15.0 * state.kelvinVoltageN;
    state.energyLevel = state.kelvinVoltageN;
  } else if (state.deviceId === 'solar') {
    const ledPower = 0.3 + 0.7 * drive;
    const transmittance = 0.04;
    const gain = transmittance * ledPower * 0.45;
    const drainW = ledPower * 0.30;
    state.batteryCharge = Math.max(0, Math.min(1, state.batteryCharge + (gain - drainW) * dt));
    state.energyLevel = state.batteryCharge;
  } else {
    state.energyLevel = drive;
  }
}

/** Mode index matching WGSL particle/roller shaders. */
export function deviceModeIndex(deviceId: string): number {
  return getDeviceModeIndex(deviceId);
}

/**
 * Compute roller positions for SEG (36 rollers).
 * @returns [x0,z0, x1,z1, ...]
 */
export function computeRollerPositions(time: number, speedMult = 1): Float32Array {
  const positions = new Float32Array(36 * 2);
  const rings = [
    { count: 8, radius: 2.5, speed: 2.0, index: 0 },
    { count: 12, radius: 4.0, speed: 1.0, index: 1 },
    { count: 16, radius: 5.5, speed: 0.5, index: 2 }
  ];
  let offset = 0;
  for (const ring of rings) {
    const startupRamp = Math.min(time * (0.25 + ring.index * 0.1), 1.0);
    for (let i = 0; i < ring.count; i++) {
      const jitterNoise = Math.sin(offset * 127.3 + ring.index * 53.7);
      const speedJitter = 1.0 + 0.04 * Math.sin(time * 1.3 + jitterNoise * 12.7);
      const angle = (i / ring.count) * Math.PI * 2
        + time * 0.5 * ring.speed * speedJitter * startupRamp * speedMult
        + ring.index * 0.22;
      positions[offset * 2] = Math.cos(angle) * ring.radius;
      positions[offset * 2 + 1] = Math.sin(angle) * ring.radius;
      offset++;
    }
  }
  return positions;
}
