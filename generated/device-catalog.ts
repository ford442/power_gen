/**
 * AUTO-GENERATED from physics/devices.json — do not edit.
 * Regenerate: npm run codegen:catalog
 */

/** '' = plain fixed-point, 'si' = SI-prefix the unit, 'exp' = exponential. */
export type TelemetryValueFormat = '' | 'si' | 'exp';

/** Display schema for one telemetry key (units live in the catalog, not the UI). */
export interface TelemetryFieldMeta {
  label: string;
  unit: string;
  digits: number;
  /** Multiply the raw hub value before formatting (e.g. 0–1 → %). */
  scale?: number;
  format?: TelemetryValueFormat;
  /** In the CSV / JSON export, replay and analysis, but not among the focused bench's readouts. */
  exportOnly?: boolean;
}

/** Operator-chrome metadata for a device's mode button (index.html has none hand-listed). */
export interface DeviceChrome {
  emoji: string;
  label: string;
  sort: number;
}

export interface DeviceCatalogEntry {
  id: string;
  label: string;
  category: string;
  chrome?: DeviceChrome;
  shaderMode: number;
  wasmMode: number | null;
  telemetryKeys: readonly string[];
  telemetry: Record<string, TelemetryFieldMeta>;
  fidelity: string;
}

export const DEVICE_CATALOG = [
  {
    id: 'seg',
    label: "SEG",
    category: 'core',
    chrome: { emoji: "🔮", label: "SEG Generator", sort: 0 } as DeviceChrome | undefined,
    shaderMode: 0,
    wasmMode: 0 as number | null,
    telemetryKeys: ['rpm', 'omega', 'corona', 'voltage', 'current', 'power', 'fieldSim', 'energyDensity'] as const,
    telemetry: {
      "rpm": { label: "RPM", unit: "RPM", digits: 0 },
      "omega": { label: "omega", unit: "rad/s", digits: 3 },
      "corona": { label: "Corona", unit: "%", digits: 0, scale: 100 },
      "voltage": { label: "V", unit: "V", digits: 2 },
      "current": { label: "I", unit: "A", digits: 3 },
      "power": { label: "P", unit: "W", digits: 1 },
      "fieldSim": { label: "B_sim", unit: "T", digits: 3 },
      "energyDensity": { label: "u_E", unit: "J/m³", digits: 1 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "Rotor drive law + computed magnet hold and grip per ring, TS = C++",
  },
  {
    id: 'heron',
    label: "Heron's Fountain",
    category: 'core',
    chrome: { emoji: "💧", label: "Heron's Fountain", sort: 1 } as DeviceChrome | undefined,
    shaderMode: 1,
    wasmMode: 1 as number | null,
    telemetryKeys: ['heronHead', 'heronHeadMax', 'heronVExit', 'heronFlowRateLmin', 'heronPressureKPa', 'heronJetIdealM', 'heronJetHeightM'] as const,
    telemetry: {
      "heronHead": { label: "Head", unit: "m", digits: 2 },
      "heronHeadMax": { label: "Head_max", unit: "m", digits: 2 },
      "heronVExit": { label: "v_exit", unit: "m/s", digits: 2 },
      "heronFlowRateLmin": { label: "Q", unit: "L/min", digits: 1 },
      "heronPressureKPa": { label: "p", unit: "kPa", digits: 1 },
      "heronJetIdealM": { label: "Jet v²/2g", unit: "m", digits: 3 },
      "heronJetHeightM": { label: "Jet (liquid)", unit: "m", digits: 3 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM (Bernoulli + Darcy–Weisbach); jet and pool: MLS-MPM liquid on WebGPU",
  },
  {
    id: 'kelvin',
    label: "Kelvin's Thunderstorm",
    category: 'core',
    chrome: { emoji: "⚡", label: "Kelvin Thunderstorm", sort: 2 } as DeviceChrome | undefined,
    shaderMode: 2,
    wasmMode: 2 as number | null,
    telemetryKeys: ['kelvinV', 'kelvinVoltageN', 'kelvinVbreak', 'kelvinE', 'kelvinSparkTimer', 'kelvinLandedShare'] as const,
    telemetry: {
      "kelvinV": { label: "V", unit: "V", digits: 0 },
      "kelvinVoltageN": { label: "V/V_break", unit: "%", digits: 0, scale: 100 },
      "kelvinVbreak": { label: "V_break", unit: "V", digits: 0 },
      "kelvinE": { label: "E", unit: "V/m", digits: 3, format: 'si' as TelemetryValueFormat },
      "kelvinSparkTimer": { label: "spark", unit: "s", digits: 3 },
      "kelvinLandedShare": { label: "Drops landing", unit: "%", digits: 0, scale: 100 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM (capacitive + spark); drops: SI, charged, in the rings' field (MLS-MPM on WebGPU, CPU on WebGL2)",
  },
  {
    id: 'solar',
    label: "Solar / LED",
    category: 'core',
    chrome: { emoji: "☀️", label: "LEDs + Solar", sort: 3 } as DeviceChrome | undefined,
    shaderMode: 3,
    wasmMode: 3 as number | null,
    telemetryKeys: ['batteryCharge'] as const,
    telemetry: {
      "batteryCharge": { label: "SOC", unit: "%", digits: 0, scale: 100 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM (battery SOC)",
  },
  {
    id: 'peltier',
    label: "Peltier",
    category: 'core',
    chrome: { emoji: "🔥", label: "Peltier", sort: 5 } as DeviceChrome | undefined,
    shaderMode: 4,
    wasmMode: 4 as number | null,
    telemetryKeys: ['peltierHotK', 'peltierColdK', 'peltierDeltaT', 'peltierVoltage', 'peltierCurrent', 'peltierPowerW', 'peltierCOP', 'peltierQcW', 'peltierQhW'] as const,
    telemetry: {
      "peltierHotK": { label: "T sink side", unit: "K", digits: 1 },
      "peltierColdK": { label: "T load side", unit: "K", digits: 1 },
      "peltierDeltaT": { label: "ΔT", unit: "K", digits: 1 },
      "peltierVoltage": { label: "V", unit: "V", digits: 2 },
      "peltierCurrent": { label: "I", unit: "A", digits: 2 },
      "peltierPowerW": { label: "P in", unit: "W", digits: 1 },
      "peltierCOP": { label: "COP", unit: "", digits: 2 },
      "peltierQcW": { label: "Q pumped", unit: "W", digits: 2 },
      "peltierQhW": { label: "Q rejected", unit: "W", digits: 1 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM (thermoelectric cooler: 1-D leg, 24 cells + 4 end nodes, ros23)",
  },
  {
    id: 'mhd',
    label: "MHD Channel",
    category: 'core',
    chrome: { emoji: "🌊", label: "MHD Generator", sort: 4 } as DeviceChrome | undefined,
    shaderMode: 5,
    wasmMode: 5 as number | null,
    telemetryKeys: ['mhdFlowU', 'mhdBFieldT', 'mhdHartmann', 'mhdVoltage', 'mhdCurrent', 'mhdPowerW'] as const,
    telemetry: {
      "mhdFlowU": { label: "U", unit: "m/s", digits: 2 },
      "mhdBFieldT": { label: "B", unit: "T", digits: 2 },
      "mhdHartmann": { label: "Ha", unit: "", digits: 1 },
      "mhdVoltage": { label: "V", unit: "V", digits: 3 },
      "mhdCurrent": { label: "I", unit: "A", digits: 1 },
      "mhdPowerW": { label: "P", unit: "W", digits: 2 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM (mean flow: Hartmann wall friction + circuit braking, derived); profile: analytic Hartmann",
  },
  {
    id: 'maglev',
    label: "Magnetic Levitation",
    category: 'quanta',
    chrome: { emoji: "🧲", label: "Mag Levitation", sort: 6 } as DeviceChrome | undefined,
    shaderMode: 6,
    wasmMode: 6 as number | null,
    telemetryKeys: ['maglevGapMm', 'maglevFieldT', 'maglevLiftN', 'maglevRpm'] as const,
    telemetry: {
      "maglevGapMm": { label: "gap", unit: "mm", digits: 2 },
      "maglevFieldT": { label: "B", unit: "T", digits: 3 },
      "maglevLiftN": { label: "F_z", unit: "N", digits: 2 },
      "maglevRpm": { label: "RPM", unit: "RPM", digits: 0 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM (spring–damper gap ODE), JS fallback mirrors it",
  },
  {
    id: 'pulse-coil',
    label: "Pulse Coil (R–L)",
    category: 'quanta',
    chrome: { emoji: "🔋", label: "Pulse Coil", sort: 9 } as DeviceChrome | undefined,
    shaderMode: 7,
    wasmMode: null as number | null,
    telemetryKeys: ['pulseCoilCurrentA', 'pulseCoilVCap', 'pulseCoilBPeakT', 'pulseCoilArmatureMm'] as const,
    telemetry: {
      "pulseCoilCurrentA": { label: "I", unit: "A", digits: 2 },
      "pulseCoilVCap": { label: "V_cap", unit: "V", digits: 1 },
      "pulseCoilBPeakT": { label: "B_pk", unit: "T", digits: 3 },
      "pulseCoilArmatureMm": { label: "x", unit: "mm", digits: 2 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "JS-only (fallback-physics for pulseCoilBPeakT)",
  },
  {
    id: 'homopolar',
    label: "Homopolar Generator",
    category: 'quanta',
    chrome: { emoji: "⚙️", label: "Homopolar", sort: 7 } as DeviceChrome | undefined,
    shaderMode: 8,
    wasmMode: 7 as number | null,
    telemetryKeys: ['homopolarRpm', 'homopolarEmfV', 'homopolarCurrentA', 'homopolarFieldT'] as const,
    telemetry: {
      "homopolarRpm": { label: "RPM", unit: "RPM", digits: 0 },
      "homopolarEmfV": { label: "EMF", unit: "V", digits: 3, format: 'si' as TelemetryValueFormat },
      "homopolarCurrentA": { label: "I", unit: "A", digits: 3 },
      "homopolarFieldT": { label: "B", unit: "T", digits: 3 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM (Faraday disc L–R + back-EMF)",
  },
  {
    id: 'halbach-viz',
    label: "Halbach Field Viz",
    category: 'quanta',
    chrome: { emoji: "🧭", label: "Halbach Field", sort: 8 } as DeviceChrome | undefined,
    shaderMode: 9,
    wasmMode: null as number | null,
    telemetryKeys: ['halbachSegmentCount', 'halbachMagAngleDeg', 'halbachPeakBT', 'halbachPeriodM', 'halbachDipoleForceN'] as const,
    telemetry: {
      "halbachSegmentCount": { label: "N", unit: "", digits: 0 },
      "halbachMagAngleDeg": { label: "θ", unit: "°", digits: 1 },
      "halbachPeakBT": { label: "|B|", unit: "T", digits: 4 },
      "halbachPeriodM": { label: "λ", unit: "m", digits: 3, format: 'si' as TelemetryValueFormat },
      "halbachDipoleForceN": { label: "F", unit: "N", digits: 3, format: 'si' as TelemetryValueFormat },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "JS-only (CPU field-line viz); estimateHalbachFieldT is a free WASM helper, not a plant",
  },
  {
    id: 'transformer',
    label: "Mutual Induction",
    category: 'quanta',
    chrome: { emoji: "🔌", label: "Mutual Induction", sort: 10 } as DeviceChrome | undefined,
    shaderMode: 10,
    wasmMode: 8 as number | null,
    telemetryKeys: ['transformerVp', 'transformerVs', 'transformerIpA', 'transformerIsA', 'transformerK', 'transformerFluxN'] as const,
    telemetry: {
      "transformerVp": { label: "V_p", unit: "V", digits: 2 },
      "transformerVs": { label: "V_s", unit: "V", digits: 2 },
      "transformerIpA": { label: "I_p", unit: "A", digits: 3 },
      "transformerIsA": { label: "I_s", unit: "A", digits: 3 },
      "transformerK": { label: "k", unit: "", digits: 3 },
      "transformerFluxN": { label: "Φ", unit: "Wb", digits: 3, format: 'si' as TelemetryValueFormat },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM coupled-inductor RK4 ODE (?wasmPhysics=1); JS fallback mirrors it",
  },
  {
    id: 'vdg',
    label: "Van de Graaff",
    category: 'quanta',
    chrome: { emoji: "⚡️", label: "Van de Graaff", sort: 11 } as DeviceChrome | undefined,
    shaderMode: 12,
    wasmMode: 9 as number | null,
    telemetryKeys: ['vdgVoltage', 'vdgBeltMps', 'vdgChargeC', 'vdgSparkHz'] as const,
    telemetry: {
      "vdgVoltage": { label: "V", unit: "V", digits: 0 },
      "vdgBeltMps": { label: "belt", unit: "m/s", digits: 2 },
      "vdgChargeC": { label: "Q", unit: "C", digits: 2, format: 'si' as TelemetryValueFormat },
      "vdgSparkHz": { label: "spark", unit: "Hz", digits: 2 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM belt-charge/sphere-capacitance/spark-gap ODE (?wasmPhysics=1); JS fallback",
  },
  {
    id: 'hall',
    label: "Hall-Effect Bench",
    category: 'quanta',
    chrome: { emoji: "🧲", label: "Hall-Effect Bench", sort: 12 } as DeviceChrome | undefined,
    shaderMode: 13,
    wasmMode: 10 as number | null,
    telemetryKeys: ['hallVoltage', 'hallCurrent', 'hallFieldT', 'hallCoeff'] as const,
    telemetry: {
      "hallVoltage": { label: "V_H", unit: "V", digits: 2, format: 'si' as TelemetryValueFormat },
      "hallCurrent": { label: "I", unit: "A", digits: 3 },
      "hallFieldT": { label: "B", unit: "T", digits: 3 },
      "hallCoeff": { label: "R_H", unit: "m³/C", digits: 3, format: 'exp' as TelemetryValueFormat },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM I·B→Hall-voltage ODE (?wasmPhysics=1); JS fallback",
  },
  {
    id: 'lorentz-sled',
    label: "Lorentz Rail Sled",
    category: 'quanta',
    chrome: { emoji: "🛤️", label: "Lorentz Rail Sled", sort: 13 } as DeviceChrome | undefined,
    shaderMode: 14,
    wasmMode: 11 as number | null,
    telemetryKeys: ['lorentzSledVms', 'lorentzCurrentA', 'lorentzFieldT', 'lorentzForceN', 'lorentzPositionM'] as const,
    telemetry: {
      "lorentzSledVms": { label: "v", unit: "m/s", digits: 2 },
      "lorentzCurrentA": { label: "I", unit: "A", digits: 2 },
      "lorentzFieldT": { label: "B", unit: "T", digits: 3 },
      "lorentzForceN": { label: "F", unit: "N", digits: 3 },
      "lorentzPositionM": { label: "x", unit: "m", digits: 3 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM R–L + back-EMF + Lorentz force ODE (?wasmPhysics=1); JS fallback mirrors it",
  },
  {
    id: 'jumping-ring',
    label: "Thomson Jumping Ring",
    category: 'quanta',
    chrome: { emoji: "💍", label: "Jumping Ring", sort: 14 } as DeviceChrome | undefined,
    shaderMode: 15,
    wasmMode: 12 as number | null,
    telemetryKeys: ['ringHeightM', 'ringCurrentA', 'ringPrimaryIA', 'ringForceN', 'ringCouplingK'] as const,
    telemetry: {
      "ringHeightM": { label: "h", unit: "m", digits: 3 },
      "ringCurrentA": { label: "I_ring", unit: "A", digits: 1 },
      "ringPrimaryIA": { label: "I_p", unit: "A", digits: 2 },
      "ringForceN": { label: "F_z", unit: "N", digits: 3 },
      "ringCouplingK": { label: "k(h)", unit: "", digits: 3 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "WASM coupled L–M(h) ODE (adaptive Dormand–Prince 5(4)) with ring mass/gravity (?wasmPhysics=1); JS fallback mirrors it",
  },
  {
    id: 'drop-tube',
    label: "Lenz Drop Tube",
    category: 'quanta',
    chrome: { emoji: "⏬", label: "Drop Tube", sort: 15 } as DeviceChrome | undefined,
    shaderMode: 16,
    wasmMode: null as number | null,
    telemetryKeys: ['dropTubeVMps', 'dropTubeTerminalVMps', 'dropTubeDragN', 'dropTubeEddyIA', 'dropTubeDepthM'] as const,
    telemetry: {
      "dropTubeVMps": { label: "v", unit: "m/s", digits: 3 },
      "dropTubeTerminalVMps": { label: "v_t", unit: "m/s", digits: 3 },
      "dropTubeDragN": { label: "F_drag", unit: "N", digits: 3 },
      "dropTubeEddyIA": { label: "I_eddy", unit: "A", digits: 1 },
      "dropTubeDepthM": { label: "depth", unit: "m", digits: 3 },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "JS-only algebraic eddy drag (point dipole, thin-walled tube): v_t = m·g/k, exact exponential step",
  },
  {
    id: 'home-solar',
    label: "Home Solar + Battery",
    category: 'quanta',
    chrome: { emoji: "🏠", label: "Home Solar", sort: 16 } as DeviceChrome | undefined,
    shaderMode: 17,
    wasmMode: null as number | null,
    telemetryKeys: ['homeSolarPvW', 'homeSolarSoc', 'homeSolarBatteryV', 'homeSolarBatteryA', 'homeSolarLoadW', 'homeSolarGridW', 'homeSolarEfficiency', 'homeSolarYieldKwh', 'homeSolarForecastKwh', 'homeSolarScooterW', 'homeSolarDay', 'homeSolarHour', 'homeLedgerPvHouseKwh', 'homeLedgerPvBatteryKwh', 'homeLedgerPvGridKwh', 'homeLedgerPvScooterKwh', 'homeLedgerBatteryHouseKwh', 'homeLedgerBatteryScooterKwh', 'homeLedgerGridHouseKwh', 'homeLedgerGridScooterKwh'] as const,
    telemetry: {
      "homeSolarPvW": { label: "P_pv", unit: "W", digits: 0 },
      "homeSolarSoc": { label: "SoC", unit: "%", digits: 0, scale: 100 },
      "homeSolarBatteryV": { label: "V_batt", unit: "V", digits: 1 },
      "homeSolarBatteryA": { label: "I_batt", unit: "A", digits: 1 },
      "homeSolarLoadW": { label: "P_load", unit: "W", digits: 0 },
      "homeSolarGridW": { label: "P_grid", unit: "W", digits: 0 },
      "homeSolarEfficiency": { label: "η_sys", unit: "%", digits: 1, scale: 100 },
      "homeSolarYieldKwh": { label: "E_today", unit: "kWh", digits: 2 },
      "homeSolarForecastKwh": { label: "E_day est.", unit: "kWh", digits: 1 },
      "homeSolarScooterW": { label: "P_scooter", unit: "W", digits: 0 },
      "homeSolarDay": { label: "Day", unit: "", digits: 0, exportOnly: true },
      "homeSolarHour": { label: "Hour", unit: "h", digits: 2, exportOnly: true },
      "homeLedgerPvHouseKwh": { label: "E PV→house", unit: "kWh", digits: 3, exportOnly: true },
      "homeLedgerPvBatteryKwh": { label: "E PV→battery", unit: "kWh", digits: 3, exportOnly: true },
      "homeLedgerPvGridKwh": { label: "E PV→grid", unit: "kWh", digits: 3, exportOnly: true },
      "homeLedgerPvScooterKwh": { label: "E PV→scooter", unit: "kWh", digits: 3, exportOnly: true },
      "homeLedgerBatteryHouseKwh": { label: "E battery→house", unit: "kWh", digits: 3, exportOnly: true },
      "homeLedgerBatteryScooterKwh": { label: "E battery→scooter", unit: "kWh", digits: 3, exportOnly: true },
      "homeLedgerGridHouseKwh": { label: "E grid→house", unit: "kWh", digits: 3, exportOnly: true },
      "homeLedgerGridScooterKwh": { label: "E grid→scooter", unit: "kWh", digits: 3, exportOnly: true },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "JS-only energy balance: clear-sky sun × clarity, NOCT panel temperature, flat inverter η, lumped LFP pack (OCV(SoC) + R); a compressed 2-minute day",
  },
  {
    id: 'e-scooter',
    label: "E-Scooter Energy System",
    category: 'quanta',
    chrome: { emoji: "🛴", label: "E-Scooter", sort: 17 } as DeviceChrome | undefined,
    shaderMode: 18,
    wasmMode: null as number | null,
    telemetryKeys: ['scooterSpeedKmh', 'scooterSoc', 'scooterBatteryV', 'scooterBatteryA', 'scooterBatteryTempC', 'scooterMotorW', 'scooterRegenW', 'scooterSolarW', 'scooterAuxW', 'scooterBrakeHeatW', 'scooterRecoveredWh', 'scooterWhPerKm', 'scooterRegenEff', 'scooterChargerW', 'scooterTripMode', 'scooterRouteM', 'scooterLedgerChargerKwh', 'scooterLedgerDeckKwh', 'scooterLedgerGeneratorKwh', 'scooterLedgerRegenKwh', 'scooterLedgerRoadKwh', 'scooterLedgerHeatKwh', 'scooterLedgerKm', 'scooterChallenge'] as const,
    telemetry: {
      "scooterSpeedKmh": { label: "v", unit: "km/h", digits: 1 },
      "scooterSoc": { label: "SoC", unit: "%", digits: 2, scale: 100 },
      "scooterBatteryV": { label: "V_batt", unit: "V", digits: 1 },
      "scooterBatteryA": { label: "I_batt", unit: "A", digits: 1 },
      "scooterBatteryTempC": { label: "T_pack", unit: "°C", digits: 1 },
      "scooterMotorW": { label: "P_hub", unit: "W", digits: 0 },
      "scooterRegenW": { label: "P_regen", unit: "W", digits: 0 },
      "scooterSolarW": { label: "P_solar", unit: "W", digits: 1 },
      "scooterAuxW": { label: "P_gen", unit: "W", digits: 0 },
      "scooterBrakeHeatW": { label: "P_friction", unit: "W", digits: 0 },
      "scooterRecoveredWh": { label: "E_regen", unit: "Wh", digits: 2 },
      "scooterWhPerKm": { label: "Wh/km", unit: "Wh/km", digits: 1 },
      "scooterRegenEff": { label: "η_regen", unit: "%", digits: 0, scale: 100 },
      "scooterChargerW": { label: "P_charger", unit: "W", digits: 0 },
      "scooterTripMode": { label: "Trip (0 home, 1 out, 2 away, 3 back)", unit: "", digits: 0, exportOnly: true },
      "scooterRouteM": { label: "From home", unit: "m", digits: 0, exportOnly: true },
      "scooterLedgerChargerKwh": { label: "E charger→pack", unit: "kWh", digits: 4, exportOnly: true },
      "scooterLedgerDeckKwh": { label: "E deck solar", unit: "kWh", digits: 4, exportOnly: true },
      "scooterLedgerGeneratorKwh": { label: "E generator", unit: "kWh", digits: 4, exportOnly: true },
      "scooterLedgerRegenKwh": { label: "E regen", unit: "kWh", digits: 4, exportOnly: true },
      "scooterLedgerRoadKwh": { label: "E road", unit: "kWh", digits: 4, exportOnly: true },
      "scooterLedgerHeatKwh": { label: "E heat", unit: "kWh", digits: 4, exportOnly: true },
      "scooterLedgerKm": { label: "Commuted", unit: "km", digits: 2, exportOnly: true },
      "scooterChallenge": { label: "Challenge (1 running, 2 won, 3 lost)", unit: "", digits: 0, exportOnly: true },
    } as Record<string, TelemetryFieldMeta>,
    fidelity: "JS-only, real time: point-mass vehicle, BLDC hub as a DC equivalent with limited regen and a friction brake, lumped NMC pack and temperatures, deck solar + one extra generator",
  },
] as const;

/** Mode-button chrome for devices that have one, in display order. */
export const MODE_BUTTON_CHROME: readonly { id: string; emoji: string; label: string; sort: number }[] = [
  { id: 'seg', emoji: "🔮", label: "SEG Generator", sort: 0 },
  { id: 'heron', emoji: "💧", label: "Heron's Fountain", sort: 1 },
  { id: 'kelvin', emoji: "⚡", label: "Kelvin Thunderstorm", sort: 2 },
  { id: 'solar', emoji: "☀️", label: "LEDs + Solar", sort: 3 },
  { id: 'mhd', emoji: "🌊", label: "MHD Generator", sort: 4 },
  { id: 'peltier', emoji: "🔥", label: "Peltier", sort: 5 },
  { id: 'maglev', emoji: "🧲", label: "Mag Levitation", sort: 6 },
  { id: 'homopolar', emoji: "⚙️", label: "Homopolar", sort: 7 },
  { id: 'halbach-viz', emoji: "🧭", label: "Halbach Field", sort: 8 },
  { id: 'pulse-coil', emoji: "🔋", label: "Pulse Coil", sort: 9 },
  { id: 'transformer', emoji: "🔌", label: "Mutual Induction", sort: 10 },
  { id: 'vdg', emoji: "⚡️", label: "Van de Graaff", sort: 11 },
  { id: 'hall', emoji: "🧲", label: "Hall-Effect Bench", sort: 12 },
  { id: 'lorentz-sled', emoji: "🛤️", label: "Lorentz Rail Sled", sort: 13 },
  { id: 'jumping-ring', emoji: "💍", label: "Jumping Ring", sort: 14 },
  { id: 'drop-tube', emoji: "⏬", label: "Drop Tube", sort: 15 },
  { id: 'home-solar', emoji: "🏠", label: "Home Solar", sort: 16 },
  { id: 'e-scooter', emoji: "🛴", label: "E-Scooter", sort: 17 },
];

/**
 * One operator setpoint slider (physics/devices.json `setpoints`). The panel
 * generates the control; it only ever *writes* `api(value)` or
 * `physicsState[stateKey] = value` — the plant clock reads it on its next step.
 */
export interface DeviceSetpoint {
  deviceId: string;
  /** camelCase; also the DOM id stem (`<id>Slider`, `<id>Value`, `<id>Source`). */
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  digits: number;
  /** `physicsState` field the slider writes (when no `api`). */
  stateKey: string;
  /** `physicsState` field shown while the setpoint is unset. */
  liveKey?: string;
  /** `window` function that already owns this write (e.g. setLorentzFieldT). */
  api?: string;
  /** Show a release control that hands the quantity back to the plant. */
  releasable?: boolean;
  /** Only means something while this session bus is on (`homeMobility`). */
  link?: string;
  /** What Auto means when it is a fixed value no plant key shows. */
  auto?: number;
  note?: string;
}

/** Catalog-declared setpoint sliders, in catalog order. */
export const DEVICE_SETPOINTS: readonly DeviceSetpoint[] = [
  { deviceId: 'peltier', id: 'peltierLoad', label: "Cold-side heat load", min: 0, max: 40, step: 0.5, unit: "W", digits: 1, stateKey: 'peltierLoadW', note: "Heat fed into the cold block. The block is otherwise insulated, so 0 W is the textbook zero-load case and ΔT reaches its maximum; every watt of load costs about 2 K." },
  { deviceId: 'peltier', id: 'peltierPolarity', label: "Current direction", min: -1, max: 1, step: 2, unit: "", digits: 0, stateKey: 'peltierPolarity', note: "+1 pumps heat from the block to the sink. −1 reverses the current: the junctions swap roles and the block is heated instead. The drive slider sets the magnitude." },
  { deviceId: 'pulse-coil', id: 'pulseCoilCharge', label: "Bank charge target", min: 0, max: 48, step: 1, unit: "V", digits: 0, stateKey: 'pulseCoilChargeSetpointV', liveKey: 'pulseCoilVCap', releasable: true, note: "Replaces drive × V_max as the bank's charge target; the drive slider still arms the auto-fire." },
  { deviceId: 'halbach-viz', id: 'halbachSegments', label: "Segments N", min: 4, max: 24, step: 1, unit: "", digits: 0, stateKey: 'halbachSegmentSetpoint', liveKey: 'halbachSegmentCount', releasable: true, note: "Pins N; the drive slider otherwise sweeps it, and still sets the magnetisation angle." },
  { deviceId: 'lorentz-sled', id: 'lorentzField', label: "Transverse field", min: 0, max: 1.2, step: 0.05, unit: "T", digits: 2, stateKey: 'lorentzFieldLocalT', api: 'setLorentzFieldT' },
  { deviceId: 'drop-tube', id: 'dropTubeSigma', label: "Tube conductivity σ", min: 0, max: 60, step: 0.1, unit: "MS/m", digits: 1, stateKey: 'dropTubeSigmaSetpointMSm', liveKey: 'dropTubeSigmaMSm', releasable: true, note: "Copper 59.6 · aluminium 37.7 · brass ≈ 16 · stainless ≈ 1.4 · plastic 0. Drag ∝ σ, so v_t ∝ 1/σ; at 0 there is no terminal velocity and the magnet free-falls. Auto returns to copper." },
  { deviceId: 'home-solar', id: 'homeSolarLoad', label: "House load", min: 0, max: 6000, step: 50, unit: "W", digits: 0, stateKey: 'homeSolarLoadSetpointW', liveKey: 'homeSolarLoadW', releasable: true, note: "Pins the household demand; Auto follows a daily profile (base load + morning and evening peaks). The drive slider sets sky clarity (overcast … clear)." },
  { deviceId: 'e-scooter', id: 'scooterRider', label: "Rider throttle / brake", min: -1, max: 1, step: 0.05, unit: "", digits: 2, stateKey: 'scooterRiderSetpoint', liveKey: 'scooterRiderCmd', releasable: true, note: "+ throttle, − brake (hub regen first, friction disc for the rest), flat road. Auto: a 60 s ride loop at up to drive × 25 km/h." },
  { deviceId: 'e-scooter', id: 'scooterSun', label: "Sun on the panels", min: 0, max: 1100, step: 10, unit: "W/m²", digits: 0, stateKey: 'scooterSunSetpointWm2', liveKey: 'scooterIrradianceWm2', releasable: true, note: "Irradiance on the deck panel (and canopy if fitted). Auto: 800 W/m²." },
  { deviceId: 'e-scooter', id: 'scooterGenerator', label: "Extra generator", min: 0, max: 5, step: 1, unit: "", digits: 0, stateKey: 'scooterGeneratorSetpoint', liveKey: 'scooterGeneratorIndex', releasable: true, note: "0 none · 1 solar canopy · 2 stem turbine (net loss) · 3 regen wheel (braking only) · 4 human crank · 5 petrol range extender. Auto: 0." },
  { deviceId: 'e-scooter', id: 'commuteSpeed', label: "Commute speed", min: 12, max: 25, step: 1, unit: "km/h", digits: 0, stateKey: 'scooterCommuteKmh', releasable: true, auto: 25, link: 'homeMobility', note: "Cruising speed on the 10 km way to work. Air drag grows with v², so a slower ride needs less charge." },
  { deviceId: 'e-scooter', id: 'commuteDepart', label: "Leave for work at", min: 5, max: 12, step: 0.5, unit: "h", digits: 1, stateKey: 'scooterDepartHour', releasable: true, auto: 8, link: 'homeMobility' },
  { deviceId: 'e-scooter', id: 'commuteReturn', label: "Leave work at", min: 12.5, max: 22, step: 0.5, unit: "h", digits: 1, stateKey: 'scooterReturnHour', releasable: true, auto: 17, link: 'homeMobility' },
  { deviceId: 'e-scooter', id: 'commuteChargeFrom', label: "Charge from", min: 0, max: 23.5, step: 0.5, unit: "h", digits: 1, stateKey: 'scooterChargeFromHour', releasable: true, link: 'homeMobility', note: "Hour from which a parked, plugged-in scooter may charge, until it next leaves. Auto: as soon as it is home." },
];

/** One catalog telemetry key bound to its device, CSV column and display schema. */
export interface DeviceTelemetryField extends TelemetryFieldMeta {
  deviceId: string;
  /** DeviceTelemetrySnap field name. */
  key: string;
  /** CSV / JSON export column name (snake_case of `key`). */
  column: string;
}

/**
 * Every catalog telemetry key that is a `DeviceTelemetrySnap` field, in catalog
 * order. `'seg'` is excluded: its keys live on SegOperatorTelemetry
 * (see MODE_MATRIX.md), and the SEG gauges read those directly.
 */
export const DEVICE_TELEMETRY_FIELDS: readonly DeviceTelemetryField[] = [
  { deviceId: 'heron', key: 'heronHead', column: 'heron_head', label: "Head", unit: "m", digits: 2 },
  { deviceId: 'heron', key: 'heronHeadMax', column: 'heron_head_max', label: "Head_max", unit: "m", digits: 2 },
  { deviceId: 'heron', key: 'heronVExit', column: 'heron_vexit', label: "v_exit", unit: "m/s", digits: 2 },
  { deviceId: 'heron', key: 'heronFlowRateLmin', column: 'heron_flow_rate_lmin', label: "Q", unit: "L/min", digits: 1 },
  { deviceId: 'heron', key: 'heronPressureKPa', column: 'heron_pressure_kpa', label: "p", unit: "kPa", digits: 1 },
  { deviceId: 'heron', key: 'heronJetIdealM', column: 'heron_jet_ideal_m', label: "Jet v²/2g", unit: "m", digits: 3 },
  { deviceId: 'heron', key: 'heronJetHeightM', column: 'heron_jet_height_m', label: "Jet (liquid)", unit: "m", digits: 3 },
  { deviceId: 'kelvin', key: 'kelvinV', column: 'kelvin_v', label: "V", unit: "V", digits: 0 },
  { deviceId: 'kelvin', key: 'kelvinVoltageN', column: 'kelvin_voltage_n', label: "V/V_break", unit: "%", digits: 0, scale: 100 },
  { deviceId: 'kelvin', key: 'kelvinVbreak', column: 'kelvin_vbreak', label: "V_break", unit: "V", digits: 0 },
  { deviceId: 'kelvin', key: 'kelvinE', column: 'kelvin_e', label: "E", unit: "V/m", digits: 3, format: 'si' },
  { deviceId: 'kelvin', key: 'kelvinSparkTimer', column: 'kelvin_spark_timer', label: "spark", unit: "s", digits: 3 },
  { deviceId: 'kelvin', key: 'kelvinLandedShare', column: 'kelvin_landed_share', label: "Drops landing", unit: "%", digits: 0, scale: 100 },
  { deviceId: 'solar', key: 'batteryCharge', column: 'battery_charge', label: "SOC", unit: "%", digits: 0, scale: 100 },
  { deviceId: 'peltier', key: 'peltierHotK', column: 'peltier_hot_k', label: "T sink side", unit: "K", digits: 1 },
  { deviceId: 'peltier', key: 'peltierColdK', column: 'peltier_cold_k', label: "T load side", unit: "K", digits: 1 },
  { deviceId: 'peltier', key: 'peltierDeltaT', column: 'peltier_delta_t', label: "ΔT", unit: "K", digits: 1 },
  { deviceId: 'peltier', key: 'peltierVoltage', column: 'peltier_voltage', label: "V", unit: "V", digits: 2 },
  { deviceId: 'peltier', key: 'peltierCurrent', column: 'peltier_current', label: "I", unit: "A", digits: 2 },
  { deviceId: 'peltier', key: 'peltierPowerW', column: 'peltier_power_w', label: "P in", unit: "W", digits: 1 },
  { deviceId: 'peltier', key: 'peltierCOP', column: 'peltier_cop', label: "COP", unit: "", digits: 2 },
  { deviceId: 'peltier', key: 'peltierQcW', column: 'peltier_qc_w', label: "Q pumped", unit: "W", digits: 2 },
  { deviceId: 'peltier', key: 'peltierQhW', column: 'peltier_qh_w', label: "Q rejected", unit: "W", digits: 1 },
  { deviceId: 'mhd', key: 'mhdFlowU', column: 'mhd_flow_u', label: "U", unit: "m/s", digits: 2 },
  { deviceId: 'mhd', key: 'mhdBFieldT', column: 'mhd_bfield_t', label: "B", unit: "T", digits: 2 },
  { deviceId: 'mhd', key: 'mhdHartmann', column: 'mhd_hartmann', label: "Ha", unit: "", digits: 1 },
  { deviceId: 'mhd', key: 'mhdVoltage', column: 'mhd_voltage', label: "V", unit: "V", digits: 3 },
  { deviceId: 'mhd', key: 'mhdCurrent', column: 'mhd_current', label: "I", unit: "A", digits: 1 },
  { deviceId: 'mhd', key: 'mhdPowerW', column: 'mhd_power_w', label: "P", unit: "W", digits: 2 },
  { deviceId: 'maglev', key: 'maglevGapMm', column: 'maglev_gap_mm', label: "gap", unit: "mm", digits: 2 },
  { deviceId: 'maglev', key: 'maglevFieldT', column: 'maglev_field_t', label: "B", unit: "T", digits: 3 },
  { deviceId: 'maglev', key: 'maglevLiftN', column: 'maglev_lift_n', label: "F_z", unit: "N", digits: 2 },
  { deviceId: 'maglev', key: 'maglevRpm', column: 'maglev_rpm', label: "RPM", unit: "RPM", digits: 0 },
  { deviceId: 'pulse-coil', key: 'pulseCoilCurrentA', column: 'pulse_coil_current_a', label: "I", unit: "A", digits: 2 },
  { deviceId: 'pulse-coil', key: 'pulseCoilVCap', column: 'pulse_coil_vcap', label: "V_cap", unit: "V", digits: 1 },
  { deviceId: 'pulse-coil', key: 'pulseCoilBPeakT', column: 'pulse_coil_bpeak_t', label: "B_pk", unit: "T", digits: 3 },
  { deviceId: 'pulse-coil', key: 'pulseCoilArmatureMm', column: 'pulse_coil_armature_mm', label: "x", unit: "mm", digits: 2 },
  { deviceId: 'homopolar', key: 'homopolarRpm', column: 'homopolar_rpm', label: "RPM", unit: "RPM", digits: 0 },
  { deviceId: 'homopolar', key: 'homopolarEmfV', column: 'homopolar_emf_v', label: "EMF", unit: "V", digits: 3, format: 'si' },
  { deviceId: 'homopolar', key: 'homopolarCurrentA', column: 'homopolar_current_a', label: "I", unit: "A", digits: 3 },
  { deviceId: 'homopolar', key: 'homopolarFieldT', column: 'homopolar_field_t', label: "B", unit: "T", digits: 3 },
  { deviceId: 'halbach-viz', key: 'halbachSegmentCount', column: 'halbach_segment_count', label: "N", unit: "", digits: 0 },
  { deviceId: 'halbach-viz', key: 'halbachMagAngleDeg', column: 'halbach_mag_angle_deg', label: "θ", unit: "°", digits: 1 },
  { deviceId: 'halbach-viz', key: 'halbachPeakBT', column: 'halbach_peak_bt', label: "|B|", unit: "T", digits: 4 },
  { deviceId: 'halbach-viz', key: 'halbachPeriodM', column: 'halbach_period_m', label: "λ", unit: "m", digits: 3, format: 'si' },
  { deviceId: 'halbach-viz', key: 'halbachDipoleForceN', column: 'halbach_dipole_force_n', label: "F", unit: "N", digits: 3, format: 'si' },
  { deviceId: 'transformer', key: 'transformerVp', column: 'transformer_vp', label: "V_p", unit: "V", digits: 2 },
  { deviceId: 'transformer', key: 'transformerVs', column: 'transformer_vs', label: "V_s", unit: "V", digits: 2 },
  { deviceId: 'transformer', key: 'transformerIpA', column: 'transformer_ip_a', label: "I_p", unit: "A", digits: 3 },
  { deviceId: 'transformer', key: 'transformerIsA', column: 'transformer_is_a', label: "I_s", unit: "A", digits: 3 },
  { deviceId: 'transformer', key: 'transformerK', column: 'transformer_k', label: "k", unit: "", digits: 3 },
  { deviceId: 'transformer', key: 'transformerFluxN', column: 'transformer_flux_n', label: "Φ", unit: "Wb", digits: 3, format: 'si' },
  { deviceId: 'vdg', key: 'vdgVoltage', column: 'vdg_voltage', label: "V", unit: "V", digits: 0 },
  { deviceId: 'vdg', key: 'vdgBeltMps', column: 'vdg_belt_mps', label: "belt", unit: "m/s", digits: 2 },
  { deviceId: 'vdg', key: 'vdgChargeC', column: 'vdg_charge_c', label: "Q", unit: "C", digits: 2, format: 'si' },
  { deviceId: 'vdg', key: 'vdgSparkHz', column: 'vdg_spark_hz', label: "spark", unit: "Hz", digits: 2 },
  { deviceId: 'hall', key: 'hallVoltage', column: 'hall_voltage', label: "V_H", unit: "V", digits: 2, format: 'si' },
  { deviceId: 'hall', key: 'hallCurrent', column: 'hall_current', label: "I", unit: "A", digits: 3 },
  { deviceId: 'hall', key: 'hallFieldT', column: 'hall_field_t', label: "B", unit: "T", digits: 3 },
  { deviceId: 'hall', key: 'hallCoeff', column: 'hall_coeff', label: "R_H", unit: "m³/C", digits: 3, format: 'exp' },
  { deviceId: 'lorentz-sled', key: 'lorentzSledVms', column: 'lorentz_sled_vms', label: "v", unit: "m/s", digits: 2 },
  { deviceId: 'lorentz-sled', key: 'lorentzCurrentA', column: 'lorentz_current_a', label: "I", unit: "A", digits: 2 },
  { deviceId: 'lorentz-sled', key: 'lorentzFieldT', column: 'lorentz_field_t', label: "B", unit: "T", digits: 3 },
  { deviceId: 'lorentz-sled', key: 'lorentzForceN', column: 'lorentz_force_n', label: "F", unit: "N", digits: 3 },
  { deviceId: 'lorentz-sled', key: 'lorentzPositionM', column: 'lorentz_position_m', label: "x", unit: "m", digits: 3 },
  { deviceId: 'jumping-ring', key: 'ringHeightM', column: 'ring_height_m', label: "h", unit: "m", digits: 3 },
  { deviceId: 'jumping-ring', key: 'ringCurrentA', column: 'ring_current_a', label: "I_ring", unit: "A", digits: 1 },
  { deviceId: 'jumping-ring', key: 'ringPrimaryIA', column: 'ring_primary_ia', label: "I_p", unit: "A", digits: 2 },
  { deviceId: 'jumping-ring', key: 'ringForceN', column: 'ring_force_n', label: "F_z", unit: "N", digits: 3 },
  { deviceId: 'jumping-ring', key: 'ringCouplingK', column: 'ring_coupling_k', label: "k(h)", unit: "", digits: 3 },
  { deviceId: 'drop-tube', key: 'dropTubeVMps', column: 'drop_tube_vmps', label: "v", unit: "m/s", digits: 3 },
  { deviceId: 'drop-tube', key: 'dropTubeTerminalVMps', column: 'drop_tube_terminal_vmps', label: "v_t", unit: "m/s", digits: 3 },
  { deviceId: 'drop-tube', key: 'dropTubeDragN', column: 'drop_tube_drag_n', label: "F_drag", unit: "N", digits: 3 },
  { deviceId: 'drop-tube', key: 'dropTubeEddyIA', column: 'drop_tube_eddy_ia', label: "I_eddy", unit: "A", digits: 1 },
  { deviceId: 'drop-tube', key: 'dropTubeDepthM', column: 'drop_tube_depth_m', label: "depth", unit: "m", digits: 3 },
  { deviceId: 'home-solar', key: 'homeSolarPvW', column: 'home_solar_pv_w', label: "P_pv", unit: "W", digits: 0 },
  { deviceId: 'home-solar', key: 'homeSolarSoc', column: 'home_solar_soc', label: "SoC", unit: "%", digits: 0, scale: 100 },
  { deviceId: 'home-solar', key: 'homeSolarBatteryV', column: 'home_solar_battery_v', label: "V_batt", unit: "V", digits: 1 },
  { deviceId: 'home-solar', key: 'homeSolarBatteryA', column: 'home_solar_battery_a', label: "I_batt", unit: "A", digits: 1 },
  { deviceId: 'home-solar', key: 'homeSolarLoadW', column: 'home_solar_load_w', label: "P_load", unit: "W", digits: 0 },
  { deviceId: 'home-solar', key: 'homeSolarGridW', column: 'home_solar_grid_w', label: "P_grid", unit: "W", digits: 0 },
  { deviceId: 'home-solar', key: 'homeSolarEfficiency', column: 'home_solar_efficiency', label: "η_sys", unit: "%", digits: 1, scale: 100 },
  { deviceId: 'home-solar', key: 'homeSolarYieldKwh', column: 'home_solar_yield_kwh', label: "E_today", unit: "kWh", digits: 2 },
  { deviceId: 'home-solar', key: 'homeSolarForecastKwh', column: 'home_solar_forecast_kwh', label: "E_day est.", unit: "kWh", digits: 1 },
  { deviceId: 'home-solar', key: 'homeSolarScooterW', column: 'home_solar_scooter_w', label: "P_scooter", unit: "W", digits: 0 },
  { deviceId: 'home-solar', key: 'homeSolarDay', column: 'home_solar_day', label: "Day", unit: "", digits: 0, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeSolarHour', column: 'home_solar_hour', label: "Hour", unit: "h", digits: 2, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeLedgerPvHouseKwh', column: 'home_ledger_pv_house_kwh', label: "E PV→house", unit: "kWh", digits: 3, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeLedgerPvBatteryKwh', column: 'home_ledger_pv_battery_kwh', label: "E PV→battery", unit: "kWh", digits: 3, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeLedgerPvGridKwh', column: 'home_ledger_pv_grid_kwh', label: "E PV→grid", unit: "kWh", digits: 3, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeLedgerPvScooterKwh', column: 'home_ledger_pv_scooter_kwh', label: "E PV→scooter", unit: "kWh", digits: 3, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeLedgerBatteryHouseKwh', column: 'home_ledger_battery_house_kwh', label: "E battery→house", unit: "kWh", digits: 3, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeLedgerBatteryScooterKwh', column: 'home_ledger_battery_scooter_kwh', label: "E battery→scooter", unit: "kWh", digits: 3, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeLedgerGridHouseKwh', column: 'home_ledger_grid_house_kwh', label: "E grid→house", unit: "kWh", digits: 3, exportOnly: true },
  { deviceId: 'home-solar', key: 'homeLedgerGridScooterKwh', column: 'home_ledger_grid_scooter_kwh', label: "E grid→scooter", unit: "kWh", digits: 3, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterSpeedKmh', column: 'scooter_speed_kmh', label: "v", unit: "km/h", digits: 1 },
  { deviceId: 'e-scooter', key: 'scooterSoc', column: 'scooter_soc', label: "SoC", unit: "%", digits: 2, scale: 100 },
  { deviceId: 'e-scooter', key: 'scooterBatteryV', column: 'scooter_battery_v', label: "V_batt", unit: "V", digits: 1 },
  { deviceId: 'e-scooter', key: 'scooterBatteryA', column: 'scooter_battery_a', label: "I_batt", unit: "A", digits: 1 },
  { deviceId: 'e-scooter', key: 'scooterBatteryTempC', column: 'scooter_battery_temp_c', label: "T_pack", unit: "°C", digits: 1 },
  { deviceId: 'e-scooter', key: 'scooterMotorW', column: 'scooter_motor_w', label: "P_hub", unit: "W", digits: 0 },
  { deviceId: 'e-scooter', key: 'scooterRegenW', column: 'scooter_regen_w', label: "P_regen", unit: "W", digits: 0 },
  { deviceId: 'e-scooter', key: 'scooterSolarW', column: 'scooter_solar_w', label: "P_solar", unit: "W", digits: 1 },
  { deviceId: 'e-scooter', key: 'scooterAuxW', column: 'scooter_aux_w', label: "P_gen", unit: "W", digits: 0 },
  { deviceId: 'e-scooter', key: 'scooterBrakeHeatW', column: 'scooter_brake_heat_w', label: "P_friction", unit: "W", digits: 0 },
  { deviceId: 'e-scooter', key: 'scooterRecoveredWh', column: 'scooter_recovered_wh', label: "E_regen", unit: "Wh", digits: 2 },
  { deviceId: 'e-scooter', key: 'scooterWhPerKm', column: 'scooter_wh_per_km', label: "Wh/km", unit: "Wh/km", digits: 1 },
  { deviceId: 'e-scooter', key: 'scooterRegenEff', column: 'scooter_regen_eff', label: "η_regen", unit: "%", digits: 0, scale: 100 },
  { deviceId: 'e-scooter', key: 'scooterChargerW', column: 'scooter_charger_w', label: "P_charger", unit: "W", digits: 0 },
  { deviceId: 'e-scooter', key: 'scooterTripMode', column: 'scooter_trip_mode', label: "Trip (0 home, 1 out, 2 away, 3 back)", unit: "", digits: 0, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterRouteM', column: 'scooter_route_m', label: "From home", unit: "m", digits: 0, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterLedgerChargerKwh', column: 'scooter_ledger_charger_kwh', label: "E charger→pack", unit: "kWh", digits: 4, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterLedgerDeckKwh', column: 'scooter_ledger_deck_kwh', label: "E deck solar", unit: "kWh", digits: 4, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterLedgerGeneratorKwh', column: 'scooter_ledger_generator_kwh', label: "E generator", unit: "kWh", digits: 4, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterLedgerRegenKwh', column: 'scooter_ledger_regen_kwh', label: "E regen", unit: "kWh", digits: 4, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterLedgerRoadKwh', column: 'scooter_ledger_road_kwh', label: "E road", unit: "kWh", digits: 4, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterLedgerHeatKwh', column: 'scooter_ledger_heat_kwh', label: "E heat", unit: "kWh", digits: 4, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterLedgerKm', column: 'scooter_ledger_km', label: "Commuted", unit: "km", digits: 2, exportOnly: true },
  { deviceId: 'e-scooter', key: 'scooterChallenge', column: 'scooter_challenge', label: "Challenge (1 running, 2 won, 3 lost)", unit: "", digits: 0, exportOnly: true },
];

const FIELDS_BY_DEVICE: Record<string, DeviceTelemetryField[]> = {};
for (const f of DEVICE_TELEMETRY_FIELDS) {
  if (!f.exportOnly) (FIELDS_BY_DEVICE[f.deviceId] ||= []).push(f);
}

export const TELEMETRY_FIELD_BY_COLUMN: Record<string, DeviceTelemetryField> =
  Object.fromEntries(DEVICE_TELEMETRY_FIELDS.map((f) => [f.column, f]));

/** CSV/JSON export columns for per-device telemetry, in catalog order. */
export const TELEMETRY_CSV_DEVICE_COLUMNS: readonly string[] =
  DEVICE_TELEMETRY_FIELDS.map((f) => f.column);

/** The readouts a focused device shows ([] for seg / unknown ids; export-only keys are left to the CSV). */
export function telemetryFieldsForDevice(id: string): readonly DeviceTelemetryField[] {
  return FIELDS_BY_DEVICE[id] || [];
}

export const DEVICE_BY_ID: Record<string, DeviceCatalogEntry> = Object.fromEntries(
  DEVICE_CATALOG.map((d) => [d.id, d])
);

/** C++ SimMode index by device id. JS-only devices are omitted. */
export const WASM_MODE_BY_ID: Record<string, number> = {
  'seg': 0,
  'heron': 1,
  'kelvin': 2,
  'solar': 3,
  'peltier': 4,
  'mhd': 5,
  'maglev': 6,
  'homopolar': 7,
  'transformer': 8,
  'vdg': 9,
  'hall': 10,
  'lorentz-sled': 11,
  'jumping-ring': 12,
};

export const WASM_DEVICE_IDS = ['seg', 'heron', 'kelvin', 'solar', 'peltier', 'mhd', 'maglev', 'homopolar', 'transformer', 'vdg', 'hall', 'lorentz-sled', 'jumping-ring'] as const;

export const SIM_MODE_COUNT = 13;

export const RESERVED_WASM_MODES = [] as const;

export const NEXT_SHADER_MODE = 19;

/** Identity fields for DevicePlugin registration (modeIndex = shaderMode). */
export function catalogIdentity(id: string): {
  id: string;
  label: string;
  category: string;
  modeIndex: number;
  wasmMode?: number;
} {
  const d = DEVICE_BY_ID[id];
  if (!d) throw new Error('[device-catalog] unknown id: ' + id);
  return {
    id: d.id,
    label: d.label,
    category: d.category,
    modeIndex: d.shaderMode,
    ...(d.wasmMode != null ? { wasmMode: d.wasmMode } : {}),
  };
}

export function wasmModeForDevice(id: string): number | null {
  const d = DEVICE_BY_ID[id];
  return d ? d.wasmMode : null;
}

export function shaderModeForDevice(id: string): number | null {
  const d = DEVICE_BY_ID[id];
  return d ? d.shaderMode : null;
}
