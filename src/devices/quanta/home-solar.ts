/**
 * Home solar — a residential PV + battery system as a bench.
 *
 * Rooftop/ground array → MPPT charge controller / hybrid inverter → LFP
 * battery, with a household load and the grid as the slack. The `solar`
 * core bench is the LED → cell → battery *photon* chain; this is the same
 * chain at the scale of a house, over a (compressed) day.
 *
 * **Educational energy-balance model, not a system-sizing tool.** What it does:
 *
 *   - Sun: elevation from a symmetric day (sunrise 06:00, noon peak
 *     `peakElevationDeg`), clear-sky beam G = 1000·sin(el)^0.15 W/m² (a crude air-mass falloff),
 *     times the sky clarity (the drive slider, 0.12 overcast … 1 clear).
 *     Plane-of-array gain is cos(incidence) for a south-facing fixed tilt.
 *   - Panels: P_dc = P_stc · G/1000 · (1 + γ·(T_cell − 25)), with the NOCT
 *     cell-temperature rule T_cell = T_amb + G/800·(NOCT − 20).
 *   - Inverter / MPPT: one flat efficiency (no part-load curve).
 *   - Battery: lumped LFP pack, OCV(SoC) piecewise-linear, one series
 *     resistance, one-way charge / discharge efficiency (the `solar` bench's
 *     `ledSolar.chargeEfficiency`), C-rate limited, SoC window 10 … 100 %. Its
 *     power is also limited to what fits the step, so reaching a limit neither
 *     loses nor invents energy.
 *   - Grid takes the surplus and covers the deficit (no export limit).
 *
 * Not modelled: shading, soiling, string mismatch, inverter clipping curves,
 * battery ageing, temperature of the pack, real weather, latitude / season.
 *
 * It is the hub of the home AC bus (ADR-0023, src/mobility/). Linked, every
 * other source on the bus adds to the PV and every other load to the house's,
 * the clock scale is shared, and each source → sink flow is booked. Which
 * benches those are is the catalog's `acPort` blocks (../ac-ports.ts).
 *
 * JS-only by design (`wasmMode: null`): an algebraic balance per step.
 * Shader indices: physics/devices.json (codegen) — do not hardcode.
 */

import { LED_SOLAR_CORE } from '../../../generated/physics-constants';
import { AC_HUB, AC_MEMBERS, field, ledgerKey, portW, setField } from '../ac-ports';
import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { homeLinkState } from '../../renderers/shared/home-mobility-state';
import { catalogIdentity } from '../../../generated/device-catalog';

/**
 * A typical 6 kW / 13.5 kWh home system. Kept local: these are the bench's
 * system choice (like a layout preset), not physical constants. The battery
 * one-way efficiency is the shared `ledSolar.chargeEfficiency`.
 */
export const HOME_SOLAR = Object.freeze({
  arrayStcW: 6000,
  moduleEfficiency: 0.2,
  tempCoeffPerK: -0.004,
  noctC: 45,
  ambientC: 25,
  tiltDeg: 30,
  peakElevationDeg: 60,
  inverterEfficiency: 0.96,
  batteryCapacityWh: 13500,
  batteryCells: 16,
  cellOcvEmptyV: 3.0,
  cellOcvKneeV: 3.25,
  cellOcvFlatV: 3.33,
  cellOcvFullV: 3.45,
  batteryResistanceOhm: 0.02,
  batteryMaxW: 5000,
  socMin: 0.1,
  socMax: 1.0,
  baseLoadW: 350,
  /** Real seconds per simulated day. */
  daySeconds: 120,
  clarityMin: 0.12
});

const SIM_SECONDS_PER_DAY = 86400;
/** Simulated seconds per lab second of the isolated bench. */
export const HOME_SOLAR_TIME_SCALE = SIM_SECONDS_PER_DAY / HOME_SOLAR.daySeconds;
/** One-way charge / discharge efficiency of the home battery. */
export const BATTERY_ETA = LED_SOLAR_CORE.chargeEfficiency;
const ARRAY_AREA_M2 = HOME_SOLAR.arrayStcW / (1000 * HOME_SOLAR.moduleEfficiency);
export const DEG = Math.PI / 180;

export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** Sun elevation, rad, at `hour` (0..24). Below the horizon → negative. */
export function sunElevationRad(hour: number): number {
  return Math.sin(((hour - 6) / 12) * Math.PI) * HOME_SOLAR.peakElevationDeg * DEG;
}

/** Sun azimuth from south, rad: −π/2 at sunrise (east), +π/2 at sunset (west). */
function sunAzimuthRad(hour: number): number {
  return ((hour - 12) / 6) * (Math.PI / 2);
}

/** Irradiance, W/m², on a south-facing plane at `tiltDeg` (0 = horizontal; default: the array). */
export function planeOfArrayIrradiance(hour: number, clarity: number, tiltDeg: number = HOME_SOLAR.tiltDeg): number {
  const el = sunElevationRad(hour);
  if (el <= 0) return 0;
  const ghiNormal = 1000 * Math.pow(Math.sin(el), 0.15) * clamp01(clarity);
  // Sun unit vector (x east→west, y up, z toward south); panel normal tilted toward south.
  const az = sunAzimuthRad(hour);
  const sy = Math.sin(el);
  const sz = Math.cos(el) * Math.cos(az);
  const t = tiltDeg * DEG;
  const cosInc = sy * Math.cos(t) + sz * Math.sin(t);
  // Beam on the plane + a small isotropic diffuse share, so overcast still yields a little.
  const diffuse = 0.12 * ghiNormal * (1 + Math.cos(t)) / 2;
  return Math.max(0, ghiNormal * Math.max(0, cosInc) * 0.88 + diffuse);
}

/** DC array power for a plane irradiance, W (NOCT cell temperature, linear γ). */
export function arrayDcPowerW(poaWm2: number): number {
  if (poaWm2 <= 0) return 0;
  const tCell = HOME_SOLAR.ambientC + (poaWm2 / 800) * (HOME_SOLAR.noctC - 20);
  return Math.max(0, HOME_SOLAR.arrayStcW * (poaWm2 / 1000) * (1 + HOME_SOLAR.tempCoeffPerK * (tCell - 25)));
}

/** Pack open-circuit voltage, V — LFP: steep at both ends, flat in the middle. */
export function batteryOcvV(soc: number): number {
  const s = clamp01(soc);
  const { cellOcvEmptyV: e, cellOcvKneeV: k, cellOcvFlatV: f, cellOcvFullV: u } = HOME_SOLAR;
  let cell: number;
  if (s < 0.1) cell = e + (k - e) * (s / 0.1);
  else if (s < 0.9) cell = k + (f - k) * ((s - 0.1) / 0.8);
  else cell = f + (u - f) * ((s - 0.9) / 0.1);
  return cell * HOME_SOLAR.batteryCells;
}

/** Household demand, W, at `hour`: base + morning and evening peaks. */
export function householdLoadW(hour: number): number {
  const bump = (c: number, w: number, a: number): number => a * Math.exp(-(((hour - c) / w) ** 2));
  return HOME_SOLAR.baseLoadW + bump(7.5, 1.2, 900) + bump(13, 2.5, 250) + bump(19.5, 1.8, 1700);
}

/** Sky clarity 0..1 from the drive slider. */
export function clarityFromDrive(drive: number): number {
  return HOME_SOLAR.clarityMin + (1 - HOME_SOLAR.clarityMin) * clamp01(drive);
}

/** Expected AC yield for a whole day at this clarity, kWh (trapezoid, 10-minute steps). */
export function forecastDailyYieldKwh(clarity: number): number {
  const steps = 144;
  let wh = 0;
  for (let i = 0; i < steps; i++) {
    const h = ((i + 0.5) / steps) * 24;
    wh += arrayDcPowerW(planeOfArrayIrradiance(h, clarity)) * HOME_SOLAR.inverterEfficiency * (24 / steps);
  }
  return wh / 1000;
}

export interface HomeSolarFlows {
  poaWm2: number;
  pvW: number;
  /** PV and every other source on the bus, W. */
  supplyW: number;
  loadW: number;
  /** + charging, − discharging (at the DC bus, W). */
  batteryW: number;
  /** + importing, − exporting (W). */
  gridW: number;
}

/**
 * One balance. Over a step of `stepS` simulated seconds the battery takes or
 * gives no more than it has room for (0 = the instantaneous balance).
 * `otherSourcesW` is what the bus's other sources deliver.
 */
export function balanceFlows(hour: number, clarity: number, soc: number, loadW: number, stepS = 0, otherSourcesW = 0): HomeSolarFlows {
  const poaWm2 = planeOfArrayIrradiance(hour, clarity);
  const pvW = arrayDcPowerW(poaWm2) * HOME_SOLAR.inverterEfficiency;
  const supplyW = pvW + otherSourcesW;
  const net = supplyW - loadW;
  const perSoc = stepS > 0 ? HOME_SOLAR.batteryCapacityWh * 3600 / stepS : Infinity;
  let batteryW = 0;
  if (net > 0 && soc < HOME_SOLAR.socMax - 1e-6) {
    batteryW = Math.min(net, HOME_SOLAR.batteryMaxW, (HOME_SOLAR.socMax - soc) * perSoc / BATTERY_ETA);
  } else if (net < 0 && soc > HOME_SOLAR.socMin + 1e-6) {
    batteryW = -Math.min(-net, HOME_SOLAR.batteryMaxW, (soc - HOME_SOLAR.socMin) * perSoc * BATTERY_ETA);
  }
  const gridW = loadW + batteryW - supplyW;
  return { poaWm2, pvW, supplyW, loadW, batteryW, gridW };
}

/** A finite clock scale means the bench is linked to the home AC bus; its value, else null. */
export function linkedClockScale(scale: number | null | undefined): number | null {
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : null;
}

/**
 * Book one step's flows. The sources serve the loads first, then the battery,
 * then the grid; in a deficit the battery and then the grid make up the rest.
 * Everything shares one bus, so every load is supplied by the same mix, and
 * every sink takes from the sources in proportion to what each delivers. PV and
 * the house are what the other ports leave, so the split adds up exactly.
 */
function bookFlows(state: DevicePhysicsState, f: HomeSolarFlows, simDt: number): void {
  const kwh = simDt / 3.6e6;
  const direct = Math.min(f.supplyW, f.loadW);
  const charge = Math.max(0, f.batteryW);
  const exported = Math.max(0, -f.gridW);
  const add = (source: string, sink: string, w: number): void => {
    const key = ledgerKey(source, sink);
    setField(state, key, field(state, key) + w * kwh);
  };
  const toLoads = (source: string, w: number): void => {
    let house = 1;
    for (const port of AC_MEMBERS) {
      if (port.role !== 'load') continue;
      const share = f.loadW > 0 ? portW(state, port) / f.loadW : 0;
      add(source, port.ledger, w * share);
      house -= share;
    }
    add(source, 'House', w * Math.max(0, house));
  };
  const generation = (source: string, share: number): void => {
    toLoads(source, direct * share);
    add(source, 'Battery', charge * share);
    add(source, 'Grid', exported * share);
  };
  // Clamped: rounding must not book −1e-20 when one port is all there is.
  let pv = 1;
  for (const port of AC_MEMBERS) {
    if (port.role !== 'source') continue;
    const share = f.supplyW > 0 ? portW(state, port) / f.supplyW : 0;
    generation(port.ledger, share);
    pv -= share;
  }
  generation(AC_HUB.ledger, Math.max(0, pv));
  toLoads('Battery', Math.max(0, -f.batteryW));
  toLoads('Grid', Math.max(0, f.gridW));
}

const DT_CLAMP_S = 0.1;

export const stepHomeSolarPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const realDt = Number.isFinite(dt) ? Math.max(0, Math.min(DT_CLAMP_S, dt)) : 0;
  const linked = linkedClockScale(state.homeSolarClockScale);
  const simDt = realDt * (linked ?? HOME_SOLAR_TIME_SCALE);
  const prevHour = state.homeSolarHour ?? 9;
  let hour = prevHour + simDt / 3600;
  if (hour >= 24) {
    hour -= 24;
    state.homeSolarYieldKwh = 0;
    if (linked !== null) state.homeSolarDay = (state.homeSolarDay ?? 0) + 1;
  }
  const sky = linked !== null ? state.homeSolarSkySetpoint : null;
  const clarity = typeof sky === 'number' && Number.isFinite(sky) ? clamp01(sky) : clarityFromDrive(Number.isFinite(drive) ? drive : 1);
  const pinned = state.homeSolarLoadSetpointW;
  const houseW = typeof pinned === 'number' && Number.isFinite(pinned) ? Math.max(0, pinned) : householdLoadW(hour);
  let loadW = houseW;
  let otherSourcesW = 0;
  if (linked !== null) {
    for (const port of AC_MEMBERS) {
      if (port.role === 'load') loadW += portW(state, port);
      else otherSourcesW += portW(state, port);
    }
  }
  let soc = state.homeSolarSoc ?? 0.5;

  const f = balanceFlows(hour, clarity, soc, loadW, simDt, otherSourcesW);
  const ocv = batteryOcvV(soc);
  // Pack current from P = V·I with V = OCV + I·R (charging positive).
  const R = HOME_SOLAR.batteryResistanceOhm;
  const I = (-ocv + Math.sqrt(ocv * ocv + 4 * R * f.batteryW)) / (2 * R);
  const vTerm = ocv + I * R;
  const storedW = f.batteryW >= 0 ? f.batteryW * BATTERY_ETA : f.batteryW / BATTERY_ETA;
  soc += (storedW * simDt / 3600) / HOME_SOLAR.batteryCapacityWh;
  soc = Math.max(HOME_SOLAR.socMin, Math.min(HOME_SOLAR.socMax, soc));

  if (Math.abs(clarity - (state.homeSolarClarity ?? -1)) > 1e-3) {
    state.homeSolarForecastKwh = forecastDailyYieldKwh(clarity);
  }
  state.homeSolarClarity = clarity;
  state.homeSolarHour = hour;
  state.homeSolarSoc = soc;
  state.homeSolarIrradianceWm2 = f.poaWm2;
  state.homeSolarPvW = f.pvW;
  state.homeSolarLoadW = loadW;
  state.homeSolarBatteryW = f.batteryW;
  state.homeSolarGridW = f.gridW;
  state.homeSolarBatteryV = vTerm;
  state.homeSolarBatteryA = I;
  state.homeSolarEfficiency = f.poaWm2 > 1 ? f.pvW / (f.poaWm2 * ARRAY_AREA_M2) : 0;
  state.homeSolarYieldKwh = (state.homeSolarYieldKwh ?? 0) + f.pvW * simDt / 3.6e6;
  if (linked !== null) bookFlows(state, f, simDt);
  state.energyLevel = clamp01(f.pvW / HOME_SOLAR.arrayStcW * 0.7 + soc * 0.3);
};

export function createHomeSolarPhysicsState(): Partial<DevicePhysicsState> {
  const state: Partial<DevicePhysicsState> = {
    homeSolarHour: 9,
    homeSolarSoc: 0.5,
    homeSolarLoadSetpointW: null,
    homeSolarYieldKwh: 0,
    homeSolarClarity: -1,
    energyLevel: 0,
    ...homeLinkState()
  };
  stepHomeSolarPhysics(state as DevicePhysicsState, 0, 1);
  return state;
}

/** The four normalised flows: PV, battery (signed), load, grid (signed). */
export function homeSolarParticleUniforms(
  s: Partial<Pick<DevicePhysicsState, 'homeSolarPvW' | 'homeSolarBatteryW' | 'homeSolarLoadW' | 'homeSolarGridW'>>
): [number, number, number, number] {
  const ref = HOME_SOLAR.arrayStcW;
  const sgn = (x: number): number => Math.max(-1, Math.min(1, x));
  return [
    clamp01((s.homeSolarPvW ?? 0) / ref),
    sgn((s.homeSolarBatteryW ?? 0) / HOME_SOLAR.batteryMaxW),
    clamp01((s.homeSolarLoadW ?? 0) / 3000),
    sgn((s.homeSolarGridW ?? 0) / 3000)
  ];
}

export const HOME_SOLAR_REFERENCES = [
  { title: 'Performance of Photovoltaic Arrays (NOCT cell temperature model)', authors: 'Ross & Smokler, JPL', year: 1986, note: 'T_cell = T_amb + G/800·(NOCT − 20)' },
  { title: 'Solar Engineering of Thermal Processes', authors: 'Duffie & Beckman', year: 2013, note: 'Plane-of-array geometry; isotropic diffuse sky' },
  { title: 'LiFePO4 open-circuit voltage curves', authors: 'manufacturer datasheets', year: 2020, note: 'Flat 3.25–3.33 V/cell plateau; 16 s pack ≈ 51.2 V nominal' }
];

const homeSolarComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance) => {
  return instance.physicsState?.energyLevel ?? instance.energyLevel;
};

export const homeSolarPlugin: DevicePlugin = {
  ...catalogIdentity('home-solar'),
  description: 'Home Solar + Battery: a 6 kW rooftop array feeds a hybrid inverter that charges a 13.5 kWh LFP battery, runs the house, and trades the rest with the grid, over a day compressed into two minutes. The drive slider sets sky clarity (overcast … clear); the House load slider pins demand (Auto follows a morning / evening profile). Watch PV output, battery SoC, pack voltage and current, load, grid import/export, system efficiency, and today\'s yield against the day forecast. Educational energy balance — clear-sky sun, NOCT panel temperature, flat inverter efficiency, lumped LFP pack; no shading, weather, season, ageing or clipping. Not a sizing tool. JS plant only (no WASM SimMode).',
  controlsPanelId: 'home-solar-controls',
  particleUniforms: homeSolarParticleUniforms,
  loadDraw: () => import('./home-solar-draw'),
  needsPhysicsState: true,
  defaults: {
    particleCount: 3000,
    color: [1.0, 0.8, 0.3],
    cameraOffset: [0, 14, 30]
  },
  references: HOME_SOLAR_REFERENCES,
  telemetrySchema: {
    homeSolarPvW: { label: 'PV output (AC)', unit: 'W', source: 'sim' },
    homeSolarSoc: { label: 'Battery SoC', unit: '%', source: 'sim' },
    homeSolarBatteryV: { label: 'Pack voltage', unit: 'V', source: 'sim' },
    homeSolarBatteryA: { label: 'Pack current (+ charging)', unit: 'A', source: 'sim' },
    homeSolarLoadW: { label: 'House load', unit: 'W', source: 'sim' },
    homeSolarGridW: { label: 'Grid (+ import)', unit: 'W', source: 'sim' },
    homeSolarEfficiency: { label: 'System efficiency', unit: '', source: 'sim' },
    homeSolarYieldKwh: { label: 'Yield today', unit: 'kWh', source: 'sim' },
    homeSolarForecastKwh: { label: 'Day forecast', unit: 'kWh', source: 'sim' },
    // Linked to the e-scooter (ADR-0023); 0 while isolated.
    homeSolarScooterW: { label: 'Scooter charger draw (AC)', unit: 'W', source: 'sim' },
    homeSolarDay: { label: 'Day since the link was made', unit: '', source: 'sim' },
    homeSolarHour: { label: 'Hour of the simulated day', unit: 'h', source: 'sim' },
    homeLedgerPvHouseKwh: { label: 'PV to house, total', unit: 'kWh', source: 'sim' },
    homeLedgerPvBatteryKwh: { label: 'PV to battery, total', unit: 'kWh', source: 'sim' },
    homeLedgerPvGridKwh: { label: 'PV to grid, total', unit: 'kWh', source: 'sim' },
    homeLedgerPvScooterKwh: { label: 'PV to scooter, total', unit: 'kWh', source: 'sim' },
    homeLedgerBatteryHouseKwh: { label: 'Battery to house, total', unit: 'kWh', source: 'sim' },
    homeLedgerBatteryScooterKwh: { label: 'Battery to scooter, total', unit: 'kWh', source: 'sim' },
    homeLedgerGridHouseKwh: { label: 'Grid to house, total', unit: 'kWh', source: 'sim' },
    homeLedgerGridScooterKwh: { label: 'Grid to scooter, total', unit: 'kWh', source: 'sim' }
  },
  createPhysicsState: createHomeSolarPhysicsState,
  stepPhysics: stepHomeSolarPhysics,
  computeRawEnergy: homeSolarComputeRawEnergy,
  wantsThermalHaze: false
};
