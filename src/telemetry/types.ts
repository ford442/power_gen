/** SEG operator telemetry from segOperator.computeTelemetry(). */
export interface SegOperatorTelemetry {
  status: string;
  segOmega: number;
  corona: number;
  rpmInner: number;
  rpmDisplay: number;
  rpmPct: number;
  voltage: number;
  current: number;
  power: number;
  fieldSim: number;
  fieldClaimedRef: number;
  temperature: number;
  efficiency: number;
  totalEnergy: number;
  drive: number;
  excitationPct: number;
}

/** Per-device telemetry snapshot published each frame. */
export interface DeviceTelemetrySnap {
  id: string;
  energyLevel: number;
  segOmega: number;
  corona: number;
  heronHead: number;
  heronHeadMax: number;
  heronVExit: number;
  heronFlowRateLmin: number;
  heronPressureKPa: number;
  heronJetIdealM: number;
  heronJetHeightM: number;
  kelvinV: number;
  kelvinVoltageN: number;
  kelvinVbreak: number;
  kelvinSparkTimer: number;
  kelvinE: number;
  /** Share of the droplets' charge that lands in the collectors, 0..1 (1 while not measured). */
  kelvinLandedShare: number;
  batteryCharge: number;
  maglevGapMm: number;
  maglevFieldT: number;
  maglevLiftN: number;
  maglevRpm: number;
  homopolarRpm: number;
  homopolarEmfV: number;
  homopolarCurrentA: number;
  homopolarFieldT: number;
  halbachSegmentCount: number;
  halbachMagAngleDeg: number;
  halbachPeakBT: number;
  halbachPeriodM: number;
  halbachDipoleForceN: number;
  pulseCoilCurrentA: number;
  pulseCoilVCap: number;
  pulseCoilBPeakT: number;
  pulseCoilArmatureMm: number;
  peltierHotK: number;
  peltierColdK: number;
  peltierDeltaT: number;
  peltierVoltage: number;
  peltierCurrent: number;
  peltierPowerW: number;
  peltierCOP: number;
  peltierQcW: number;
  peltierQhW: number;
  mhdFlowU: number;
  mhdBFieldT: number;
  mhdHartmann: number;
  mhdVoltage: number;
  mhdCurrent: number;
  mhdPowerW: number;
  transformerVp: number;
  transformerVs: number;
  transformerIpA: number;
  transformerIsA: number;
  transformerK: number;
  transformerFluxN: number;
  vdgVoltage: number;
  vdgBeltMps: number;
  vdgChargeC: number;
  vdgSparkHz: number;
  hallVoltage: number;
  hallCurrent: number;
  hallFieldT: number;
  hallCoeff: number;
  lorentzSledVms: number;
  lorentzCurrentA: number;
  lorentzFieldT: number;
  lorentzForceN: number;
  lorentzPositionM: number;
  ringHeightM: number;
  ringCurrentA: number;
  ringPrimaryIA: number;
  ringForceN: number;
  ringCouplingK: number;
  dropTubeVMps: number;
  dropTubeTerminalVMps: number;
  dropTubeDragN: number;
  dropTubeEddyIA: number;
  dropTubeDepthM: number;
  homeSolarPvW: number;
  homeSolarSoc: number;
  homeSolarBatteryV: number;
  homeSolarBatteryA: number;
  homeSolarLoadW: number;
  homeSolarGridW: number;
  homeSolarEfficiency: number;
  homeSolarYieldKwh: number;
  homeSolarForecastKwh: number;
  // The home ↔ scooter link (ADR-0023): 0 while the benches are isolated.
  homeSolarScooterW: number;
  homeSolarDay: number;
  homeSolarHour: number;
  homeLedgerPvHouseKwh: number;
  homeLedgerPvBatteryKwh: number;
  homeLedgerPvGridKwh: number;
  homeLedgerPvScooterKwh: number;
  homeLedgerBatteryHouseKwh: number;
  homeLedgerBatteryScooterKwh: number;
  homeLedgerGridHouseKwh: number;
  homeLedgerGridScooterKwh: number;
  scooterSpeedKmh: number;
  scooterSoc: number;
  scooterBatteryV: number;
  scooterBatteryA: number;
  scooterBatteryTempC: number;
  scooterMotorW: number;
  scooterRegenW: number;
  scooterSolarW: number;
  scooterAuxW: number;
  scooterBrakeHeatW: number;
  scooterRecoveredWh: number;
  scooterWhPerKm: number;
  scooterRegenEff: number;
  // The home ↔ scooter link (ADR-0023).
  scooterChargerW: number;
  scooterTripMode: number;
  scooterRouteM: number;
  scooterLedgerChargerKwh: number;
  scooterLedgerDeckKwh: number;
  scooterLedgerGeneratorKwh: number;
  scooterLedgerRegenKwh: number;
  scooterLedgerRoadKwh: number;
  scooterLedgerHeatKwh: number;
  scooterLedgerKm: number;
  scooterChallenge: number;
  /** Lab bus accounting (EnergyNetwork, W) — simulated, not metrology. */
  powerInW: number;
  powerOutW: number;
  efficiency: number;
}

/** Shared lab power bus snapshot (ADR-0004 phase A). */
export interface EnergyNetworkTelemetry {
  couplingEnabled: boolean;
  labBudgetW: number;
  totalAllocatedW: number;
  residualW: number;
}

/**
 * Shared lab **field** bus snapshot (ADR-0011). One entry per coupling edge,
 * keyed `from->to`. Every value is a simulated estimate propagated between
 * plants — not Maxwell, not metrology.
 */
export interface FieldCouplingLinkTelemetry {
  from: string;
  to: string;
  label: string;
  /** Raw source estimate (T) before the destination clamp. */
  sourceT: number;
  /** B in effect on the destination plant (T). */
  appliedT: number;
  clamped: boolean;
  active: boolean;
  /** Source that owns the destination this frame when this edge is shadowed. */
  shadowedBy?: string;
}

export interface FieldNetworkTelemetry {
  couplingEnabled: boolean;
  links: Record<string, FieldCouplingLinkTelemetry>;
}

/** One `ChargeNetwork` edge (ADR-0013) — simulated seed estimate, not metrology. */
export interface ChargeCouplingLinkTelemetry {
  from: string;
  to: string;
  label: string;
  /** Raw source voltage (V). */
  sourceV: number;
  /** gain × sourceV before the destination clamp (V). */
  estimateV: number;
  /** Seed written to the destination plant (V; 0 when inactive). */
  appliedV: number;
  /** Destination breakdown clamp (V). */
  maxV: number;
  clamped: boolean;
  active: boolean;
}

export interface ChargeNetworkTelemetry {
  couplingEnabled: boolean;
  links: Record<string, ChargeCouplingLinkTelemetry>;
}

/** Sim vs hardware residual (ADR-0005) — the raw comparison; estimate mode adds {@link HardwareTwinEstimate}. */
export interface HardwareShadowResidual {
  phaseErrorDeg: number;
  rpmError: number;
  /** Plant V − sensor V (mock lag on mock transport; 0 on serial until firmware adds sensors). */
  voltageError: number;
  /** Plant I − sensor I */
  currentError: number;
}

/** Optional hardware digital twin snapshot on the hub. */
export interface HardwareTwinTelemetry {
  connected: boolean;
  mock: boolean;
  /** disconnected | mock | serial | bluetooth | usb — explicit connection state machine */
  connectionState: 'disconnected' | 'mock' | 'serial' | 'bluetooth' | 'usb';
  twinMode: 'open' | 'closed' | 'estimate';
  sensorRpm: number;
  sensorPhase: number;
  sensorVoltage: number;
  sensorCurrent: number;
  /** Present when connected; primary e2e assertion field. */
  shadowResidual: HardwareShadowResidual;
  /** Line protocol from the board's `I v=N` hello; null until one arrives (v1 never sends one). */
  firmwareProtocol: number | null;
  /** Where sample times come from: v3 board µs, the v1 ms field, or host arrival. */
  sampleClock: 'board-us' | 'board-ms' | 'host';
  /** The twin's estimator (#257); null while it is off or without sim_core. */
  estimate: HardwareTwinEstimate | null;
}

/**
 * The twin's EKF (#257, cpp/src/twin/ekf.h) — what the residual gauge shows in
 * estimate mode: the *normalised innovation* ν/σ_ν per channel and the χ²
 * window, so "model wrong" (biased / correlated ν) and "sensor noisy" (white
 * but large ν) read differently. Simulated, not metrology.
 */
export interface HardwareTwinEstimate {
  /** Filtered rotor RPM and its σ. */
  rpm: number;
  rpmSd: number;
  /** Filtered coil current (A) and its σ. */
  currentA: number;
  currentSd: number;
  /** Last update's ν/σ_ν (NaN: channel not in the sample). */
  innovation: { rpm: number; current: number; voltage: number };
  /** Window NIS / dof and its two-sided 95 % χ² band (both / dof). */
  nisPerDof: number;
  chi2LoPerDof: number;
  chi2HiPerDof: number;
  consistent: boolean;
  diagnosis: 'idle' | 'consistent' | 'sensor-noisy' | 'model-mismatch' | 'overcautious';
  updates: number;
  /** A calibration profile is in use (else the catalog nominal). */
  calibrated: boolean;
  calibration: 'idle' | 'exciting' | 'fitting' | 'done' | 'failed';
}

/** Literature refs with uncertainty metadata for gauges */
export interface TelemetryMetaEntry {
  value: number;
  unit: string;
  uncertainty: number;
  isValidated: boolean;
  source: string;
}

export type TelemetryMeta = {
  B_surface: TelemetryMetaEntry;
  energyDensity_surface: TelemetryMetaEntry;
  torque_inner: TelemetryMetaEntry;
  torque_middle: TelemetryMetaEntry;
  torque_outer: TelemetryMetaEntry;
};

/** Derived scientific telemetry layer. */
export interface ScientificTelemetry {
  particleFlux: number;
  maxFieldMagnitude: number;
  avgEnergyDensity: number;
  innerRingTorque: number;
  middleRingTorque: number;
  outerRingTorque: number;
  labEnergySum?: number;
  labEnergyRms?: number;
  choresBackend?: string;
}

export interface TelemetrySnapshot {
  frameId: number;
  timeMs: number;
  dt: number;
  simTimeS: number;
  view: string;
  renderer: string | null;
  seg: SegOperatorTelemetry | null;
  devices: Record<string, DeviceTelemetrySnap>;
  scientific: ScientificTelemetry;
  energyNetwork: EnergyNetworkTelemetry | null;
  fieldNetwork: FieldNetworkTelemetry | null;
  chargeNetwork: ChargeNetworkTelemetry | null;
  /** Null when twin disconnected / unused. */
  hardwareTwin: HardwareTwinTelemetry | null;
  meta: TelemetryMeta;
  /** Present only while the replay player owns the hub (never mixed into live recording). */
  replay?: {
    active: true;
    t: number;
    duration: number;
    filename: string;
  } | null;
}

export interface PublishFrameScientific {
  particleFlux?: number;
  maxFieldMagnitude?: number;
  avgEnergyDensity?: number;
  innerRingTorque?: number;
  middleRingTorque?: number;
  outerRingTorque?: number;
  labEnergySum?: number;
  labEnergyRms?: number;
  choresBackend?: string;
}

export interface PublishFrameEnergyNetwork {
  couplingEnabled: boolean;
  labBudgetW: number;
  totalAllocatedW: number;
  residualW: number;
  devices?: Record<string, { powerInW: number; powerOutW: number; efficiency: number }>;
}

export type PublishFrameFieldNetwork = FieldNetworkTelemetry;

export type PublishFrameChargeNetwork = ChargeNetworkTelemetry;

export type PublishFrameHardwareTwin = HardwareTwinTelemetry;

export type TelemetrySubscriber = (snap: TelemetrySnapshot) => void;
