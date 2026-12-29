/**
 * AUTO-GENERATED from physics/devices.json — do not edit.
 * Regenerate: npm run codegen:catalog
 */

/**
 * Plant snapshot layout (#224 §2) — each device's `state` block in
 * physics/devices.json. Imported only by the lazy snapshot chunk
 * (src/session/plant-snapshot.ts); the entry chunk never loads it.
 */

export type DeviceStateFieldType = 'number' | 'bool' | 'enum' | 'nullable';

export interface DeviceStateField {
  /** DevicePhysicsState key (null: C++-only). */
  key: string | null;
  /** C++ path: a field of the mode's plant struct, or `@member` (null: TS-only). */
  cpp: string | null;
  type: DeviceStateFieldType;
  /** enum: the value for index 0, 1, … */
  values?: readonly string[];
  /**
   * Floats this cpp path takes (arrays only). With a `key`, physicsState
   * holds a number[] of this length and a snapshot saves it element by
   * element as `key[0]` … `key[count-1]`.
   */
  count?: number;
  /** nullable: what the C++ plant stores for "none". */
  cppNull?: number;
  /** Index into the C++ float vector (-1 when there is no cpp path). */
  offset: number;
}

export interface DeviceStateLayout {
  wasmMode: number | null;
  /** C++ vector length — `SEGSimulator::plantStateSize(wasmMode)` (0 for JS-only). */
  cppSize: number;
  /** physicsState keys set to null after a load (derived geometry the next step rebuilds). */
  clearOnLoad?: readonly string[];
  fields: readonly DeviceStateField[];
}

/** C++ vector indices every mode saves first: [simulator time, drive setpoint]. */
export const PLANT_STATE_PREFIX = { time: 0, drive: 1, length: 2 } as const;

/** FNV-1a of every state block but its `linkFields` — `PLANT_STATE_LAYOUT_HASH` in generated/plant-state.h. */
export const PLANT_STATE_LAYOUT_HASH = 0xa745ec40;

/**
 * `plantStateVersion` in physics/devices.json: bumped by hand when a plant's
 * saved state changes *meaning* (not merely layout — the hash covers that), so
 * a snapshot written before the change can be migrated on load. A snapshot
 * with no `plantStateVersion` is version 1. Migrations:
 * src/session/plant-snapshot-migrate.ts.
 */
export const PLANT_STATE_VERSION = 3;

/** First 12 hex of sha256(physics/devices.json) — which catalog wrote a snapshot. */
export const DEVICE_CATALOG_HASH = '0e218eed842f';

export const DEVICE_STATE_LAYOUT: Readonly<Record<string, DeviceStateLayout>> = {
  'seg': {
    wasmMode: 0,
    cppSize: 28,
    fields: [
      { key: "segOmega", cpp: "omega", type: 'number', offset: 2 },
      { key: "corona", cpp: "corona", type: 'number', offset: 3 },
      { key: "energyLevel", cpp: "energyLevel", type: 'number', offset: 4 },
      { key: "magneticFieldStrength", cpp: "excitation", type: 'number', offset: 5 },
      { key: "segLoadOhm", cpp: "loadOhm", type: 'number', offset: 6 },
      { key: "segLayoutIndex", cpp: "layoutIndex", type: 'number', offset: 7 },
      { key: "segPolarity", cpp: "polarity", type: 'number', offset: 8 },
      { key: "segOutM", cpp: "outM[]", type: 'number', count: 3, offset: 9 },
      { key: "segOutMs", cpp: "outMs[]", type: 'number', count: 3, offset: 12 },
      { key: "segUpM", cpp: "upM[]", type: 'number', count: 3, offset: 15 },
      { key: "segUpMs", cpp: "upMs[]", type: 'number', count: 3, offset: 18 },
      { key: "segSpin", cpp: "spin[]", type: 'number', count: 3, offset: 21 },
      { key: null, cpp: "phase", type: 'number', offset: 24 },
      { key: null, cpp: "@_ringLoadTorques[]", type: 'number', count: 3, offset: 25 },
      { key: "segPhase", cpp: null, type: 'number', offset: -1 },
      { key: "segSlipPhase", cpp: null, type: 'number', count: 3, offset: -1 }
    ]
  },
  'heron': {
    wasmMode: 1,
    cppSize: 8,
    fields: [
      { key: "heronHead", cpp: "head", type: 'number', offset: 2 },
      { key: "heronVExit", cpp: "vExit", type: 'number', offset: 3 },
      { key: "heronFlowRateLmin", cpp: "flowLmin", type: 'number', offset: 4 },
      { key: "heronPressureKPa", cpp: "pressureKPa", type: 'number', offset: 5 },
      { key: "heronReynolds", cpp: "reynolds", type: 'number', offset: 6 },
      { key: "heronHeadMax", cpp: null, type: 'number', offset: -1 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 7 }
    ]
  },
  'kelvin': {
    wasmMode: 2,
    cppSize: 9,
    fields: [
      { key: "kelvinV", cpp: "voltage", type: 'number', offset: 2 },
      { key: "kelvinSparkTimer", cpp: "sparkTimer", type: 'number', offset: 3 },
      { key: "kelvinVoltageN", cpp: "voltageN", type: 'number', offset: 4 },
      { key: "kelvinE", cpp: "E", type: 'number', offset: 5 },
      { key: "kelvinSeedCoupledV", cpp: "seedV", type: 'nullable', cppNull: 0, offset: 6 },
      { key: "kelvinCollectionEff", cpp: "collectEff", type: 'nullable', cppNull: 1, offset: 7 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 8 }
    ]
  },
  'solar': {
    wasmMode: 3,
    cppSize: 4,
    fields: [
      { key: "batteryCharge", cpp: "batteryCharge", type: 'number', offset: 2 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "ledPower", type: 'number', offset: 3 }
    ]
  },
  'peltier': {
    wasmMode: 4,
    cppSize: 44,
    fields: [
      { key: "peltierNodesK", cpp: "nodesK[]", type: 'number', count: 28, offset: 2 },
      { key: "peltierLoadW", cpp: "loadW", type: 'number', offset: 30 },
      { key: "peltierPolarity", cpp: "polarity", type: 'number', offset: 31 },
      { key: "peltierHotK", cpp: "hotK", type: 'number', offset: 32 },
      { key: "peltierColdK", cpp: "coldK", type: 'number', offset: 33 },
      { key: "peltierDeltaT", cpp: "deltaTK", type: 'number', offset: 34 },
      { key: "peltierVoltage", cpp: "voltageV", type: 'number', offset: 35 },
      { key: "peltierCurrent", cpp: "currentA", type: 'number', offset: 36 },
      { key: "peltierPowerW", cpp: "powerW", type: 'number', offset: 37 },
      { key: "peltierCOP", cpp: "cop", type: 'number', offset: 38 },
      { key: "peltierQcW", cpp: "qcW", type: 'number', offset: 39 },
      { key: "peltierQhW", cpp: "qhW", type: 'number', offset: 40 },
      { key: "peltierStepH", cpp: "stepH", type: 'number', offset: 41 },
      { key: "peltierStepErrOld", cpp: "stepErrOld", type: 'number', offset: 42 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 43 }
    ]
  },
  'mhd': {
    wasmMode: 5,
    cppSize: 9,
    fields: [
      { key: "mhdFlowU", cpp: "flowU", type: 'number', offset: 2 },
      { key: "mhdBFieldT", cpp: "bFieldT", type: 'number', offset: 3 },
      { key: "mhdHartmann", cpp: "hartmann", type: 'number', offset: 4 },
      { key: "mhdVoltage", cpp: "voltageV", type: 'number', offset: 5 },
      { key: "mhdCurrent", cpp: "currentA", type: 'number', offset: 6 },
      { key: "mhdPowerW", cpp: "powerW", type: 'number', offset: 7 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 8 }
    ]
  },
  'maglev': {
    wasmMode: 6,
    cppSize: 9,
    fields: [
      { key: "maglevGap", cpp: "gap", type: 'number', offset: 2 },
      { key: "maglevGapVel", cpp: "gapVel", type: 'number', offset: 3 },
      { key: "maglevGapMm", cpp: "gapMm", type: 'number', offset: 4 },
      { key: "maglevFieldT", cpp: "fieldT", type: 'number', offset: 5 },
      { key: "maglevLiftN", cpp: "liftN", type: 'number', offset: 6 },
      { key: "maglevRpm", cpp: "rpm", type: 'number', offset: 7 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 8 }
    ]
  },
  'pulse-coil': {
    wasmMode: null,
    cppSize: 0,
    fields: [
      { key: "pulseCoilVCap", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilChargeSetpointV", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "pulseCoilCurrent", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilCurrentA", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilPeakIA", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilBPeakT", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilArmatureM", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilArmatureMm", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilArmatureVel", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilPulseT", cpp: null, type: 'number', offset: -1 },
      { key: "pulseCoilFiring", cpp: null, type: 'bool', offset: -1 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 }
    ]
  },
  'homopolar': {
    wasmMode: 7,
    cppSize: 11,
    fields: [
      { key: "homopolarOmega", cpp: "omega", type: 'number', offset: 2 },
      { key: "homopolarAngle", cpp: "angle", type: 'number', offset: 3 },
      { key: "homopolarRpm", cpp: "rpm", type: 'number', offset: 4 },
      { key: "homopolarEmfV", cpp: "emfV", type: 'number', offset: 5 },
      { key: "homopolarCurrentA", cpp: "currentA", type: 'number', offset: 6 },
      { key: "homopolarCurrent", cpp: null, type: 'number', offset: -1 },
      { key: "homopolarFieldT", cpp: "fieldT", type: 'number', offset: 7 },
      { key: "homopolarStepH", cpp: "stepH", type: 'number', offset: 8 },
      { key: "homopolarStepErrOld", cpp: "stepErrOld", type: 'number', offset: 9 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 10 }
    ]
  },
  'halbach-viz': {
    wasmMode: null,
    cppSize: 0,
    clearOnLoad: ["halbachFieldLines"],
    fields: [
      { key: "halbachSegmentCount", cpp: null, type: 'number', offset: -1 },
      { key: "halbachSegmentSetpoint", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "halbachMagAngleDeg", cpp: null, type: 'number', offset: -1 },
      { key: "halbachLayout", cpp: null, type: 'enum', values: ["ring","linear"], offset: -1 },
      { key: "halbachPeakBT", cpp: null, type: 'number', offset: -1 },
      { key: "halbachPeriodM", cpp: null, type: 'number', offset: -1 },
      { key: "halbachDipoleForceN", cpp: null, type: 'number', offset: -1 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 }
    ]
  },
  'transformer': {
    wasmMode: 8,
    cppSize: 11,
    fields: [
      { key: "transformerPhase", cpp: "phase", type: 'number', offset: 2 },
      { key: "transformerLeakage", cpp: "leakage", type: 'bool', offset: 3 },
      { key: "transformerVp", cpp: "v1", type: 'number', offset: 4 },
      { key: "transformerVs", cpp: "v2", type: 'number', offset: 5 },
      { key: "transformerIpA", cpp: "i1", type: 'number', offset: 6 },
      { key: "transformerIsA", cpp: "i2", type: 'number', offset: 7 },
      { key: "transformerK", cpp: "k", type: 'number', offset: 8 },
      { key: "transformerFluxN", cpp: "fluxN", type: 'number', offset: 9 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 10 }
    ]
  },
  'vdg': {
    wasmMode: 9,
    cppSize: 10,
    fields: [
      { key: "vdgChargeC", cpp: "chargeC", type: 'number', offset: 2 },
      { key: "vdgVoltage", cpp: "voltage", type: 'number', offset: 3 },
      { key: "vdgBeltMps", cpp: "beltMps", type: 'number', offset: 4 },
      { key: "vdgSparkTimer", cpp: "sparkTimer", type: 'number', offset: 5 },
      { key: "vdgSparkAccum", cpp: "sparkAccum", type: 'number', offset: 6 },
      { key: "vdgSparkWindowT", cpp: "sparkWindowT", type: 'number', offset: 7 },
      { key: "vdgSparkHz", cpp: "sparkHz", type: 'number', offset: 8 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 9 }
    ]
  },
  'hall': {
    wasmMode: 10,
    cppSize: 9,
    fields: [
      { key: "hallCurrent", cpp: "current", type: 'number', offset: 2 },
      { key: "hallFieldT", cpp: "fieldT", type: 'number', offset: 3 },
      { key: "hallVoltage", cpp: "voltage", type: 'number', offset: 4 },
      { key: "hallCoeff", cpp: "coeff", type: 'number', offset: 5 },
      { key: "hallCarrierType", cpp: "carrierMetal", type: 'enum', values: ["semiconductor","metal"], offset: 6 },
      { key: "hallFieldCoupledT", cpp: "fieldCoupledT", type: 'nullable', cppNull: -1, offset: 7 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 8 }
    ]
  },
  'lorentz-sled': {
    wasmMode: 11,
    cppSize: 8,
    fields: [
      { key: "lorentzSledVms", cpp: "velocityMps", type: 'number', offset: 2 },
      { key: "lorentzCurrentA", cpp: "currentA", type: 'number', offset: 3 },
      { key: "lorentzPositionM", cpp: "positionM", type: 'number', offset: 4 },
      { key: "lorentzForceN", cpp: "forceN", type: 'number', offset: 5 },
      { key: "lorentzFieldT", cpp: "fieldT", type: 'number', offset: 6 },
      { key: "lorentzFieldLocalT", cpp: null, type: 'number', offset: -1 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 7 }
    ]
  },
  'jumping-ring': {
    wasmMode: 12,
    cppSize: 12,
    fields: [
      { key: "ringPrimaryIA", cpp: "primaryIA", type: 'number', offset: 2 },
      { key: "ringCurrentA", cpp: "ringCurrentA", type: 'number', offset: 3 },
      { key: "ringVelocityMps", cpp: "velocityMps", type: 'number', offset: 4 },
      { key: "ringHeightM", cpp: "heightM", type: 'number', offset: 5 },
      { key: "ringPhase", cpp: "phase", type: 'number', offset: 6 },
      { key: "ringForceN", cpp: "forceN", type: 'number', offset: 7 },
      { key: "ringCouplingK", cpp: "couplingK", type: 'number', offset: 8 },
      { key: "ringStepH", cpp: "stepH", type: 'number', offset: 9 },
      { key: "ringStepErrOld", cpp: "stepErrOld", type: 'number', offset: 10 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: null, cpp: "drive", type: 'number', offset: 11 }
    ]
  },
  'drop-tube': {
    wasmMode: null,
    cppSize: 0,
    fields: [
      { key: "dropTubeDepthM", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeVMps", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeStage", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeTimerS", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeClampDepthM", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeSigmaMSm", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeSigmaSetpointMSm", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "dropTubeInTube", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeTerminalVMps", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeDragN", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeEddyIA", cpp: null, type: 'number', offset: -1 },
      { key: "dropTubeEddyTrailIA", cpp: null, type: 'number', offset: -1 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 }
    ]
  },
  'home-solar': {
    wasmMode: null,
    cppSize: 0,
    fields: [
      { key: "homeSolarHour", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarSoc", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarLoadSetpointW", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "homeSolarClarity", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarIrradianceWm2", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarPvW", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarLoadW", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarBatteryW", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarGridW", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarBatteryV", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarBatteryA", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarEfficiency", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarYieldKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarForecastKwh", cpp: null, type: 'number', offset: -1 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarClockScale", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "homeSolarDay", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarScooterW", cpp: null, type: 'number', offset: -1 },
      { key: "homeSolarSkySetpoint", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "homeLedgerPvHouseKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeLedgerPvBatteryKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeLedgerPvGridKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeLedgerPvScooterKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeLedgerBatteryHouseKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeLedgerBatteryScooterKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeLedgerGridHouseKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeLedgerGridScooterKwh", cpp: null, type: 'number', offset: -1 },
      { key: "homeLedgerStartKwh", cpp: null, type: 'number', offset: -1 }
    ]
  },
  'e-scooter': {
    wasmMode: null,
    cppSize: 0,
    fields: [
      { key: "scooterSpeedMps", cpp: null, type: 'number', offset: -1 },
      { key: "scooterSoc", cpp: null, type: 'number', offset: -1 },
      { key: "scooterCycleS", cpp: null, type: 'number', offset: -1 },
      { key: "scooterRiderSetpoint", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterSunSetpointWm2", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterGeneratorSetpoint", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterBatteryTempC", cpp: null, type: 'number', offset: -1 },
      { key: "scooterMotorTempC", cpp: null, type: 'number', offset: -1 },
      { key: "scooterDiscTempC", cpp: null, type: 'number', offset: -1 },
      { key: "scooterDistanceM", cpp: null, type: 'number', offset: -1 },
      { key: "scooterNetWh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterRecoveredWh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterBrakeJ", cpp: null, type: 'number', offset: -1 },
      { key: "scooterIceOn", cpp: null, type: 'bool', offset: -1 },
      { key: "scooterFuelG", cpp: null, type: 'number', offset: -1 },
      { key: "scooterSpeedKmh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterRiderCmd", cpp: null, type: 'number', offset: -1 },
      { key: "scooterGradePct", cpp: null, type: 'number', offset: -1 },
      { key: "scooterIrradianceWm2", cpp: null, type: 'number', offset: -1 },
      { key: "scooterGeneratorIndex", cpp: null, type: 'number', offset: -1 },
      { key: "scooterBatteryV", cpp: null, type: 'number', offset: -1 },
      { key: "scooterBatteryA", cpp: null, type: 'number', offset: -1 },
      { key: "scooterBatteryW", cpp: null, type: 'number', offset: -1 },
      { key: "scooterMotorA", cpp: null, type: 'number', offset: -1 },
      { key: "scooterMotorW", cpp: null, type: 'number', offset: -1 },
      { key: "scooterRegenW", cpp: null, type: 'number', offset: -1 },
      { key: "scooterSolarW", cpp: null, type: 'number', offset: -1 },
      { key: "scooterAuxW", cpp: null, type: 'number', offset: -1 },
      { key: "scooterAuxDragW", cpp: null, type: 'number', offset: -1 },
      { key: "scooterBrakeHeatW", cpp: null, type: 'number', offset: -1 },
      { key: "scooterFrictionN", cpp: null, type: 'number', offset: -1 },
      { key: "scooterWhPerKm", cpp: null, type: 'number', offset: -1 },
      { key: "scooterRegenEff", cpp: null, type: 'number', offset: -1 },
      { key: "energyLevel", cpp: null, type: 'number', offset: -1 },
      { key: "scooterClockScale", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterTripMode", cpp: null, type: 'number', offset: -1 },
      { key: "scooterRouteM", cpp: null, type: 'number', offset: -1 },
      { key: "scooterDwellS", cpp: null, type: 'number', offset: -1 },
      { key: "scooterPlugged", cpp: null, type: 'bool', offset: -1 },
      { key: "scooterChargeNow", cpp: null, type: 'bool', offset: -1 },
      { key: "scooterSchedule", cpp: null, type: 'bool', offset: -1 },
      { key: "scooterLastOutDay", cpp: null, type: 'number', offset: -1 },
      { key: "scooterCommuteKmh", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterDepartHour", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterReturnHour", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterChargeFromHour", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterChargerW", cpp: null, type: 'number', offset: -1 },
      { key: "scooterSunCoupledWm2", cpp: null, type: 'nullable', cppNull: -1, offset: -1 },
      { key: "scooterLedgerChargerKwh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterLedgerDeckKwh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterLedgerGeneratorKwh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterLedgerRegenKwh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterLedgerRoadKwh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterLedgerHeatKwh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterLedgerKm", cpp: null, type: 'number', offset: -1 },
      { key: "scooterLedgerStartKwh", cpp: null, type: 'number', offset: -1 },
      { key: "scooterChallenge", cpp: null, type: 'number', offset: -1 }
    ]
  }
};
