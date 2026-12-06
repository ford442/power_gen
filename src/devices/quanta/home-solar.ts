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
 *     `ledSolar.chargeEfficiency`), C-rate limited, SoC window 10 … 100 %.
 *   - Grid takes the surplus and covers the deficit (no export limit).
 *
 * Not modelled: shading, soiling, string mismatch, inverter clipping curves,
 * battery ageing, temperature of the pack, real weather, latitude / season.
 *
 * JS-only by design (`wasmMode: null`): an algebraic balance per step.
 * Shader indices: physics/devices.json (codegen) — do not hardcode.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import {
  MATERIAL_COPPER,
  MATERIAL_LAB_BASE,
  MATERIAL_STRUCTURAL
} from '../material-roles';
import { writeMeshCylinders } from '../update-helpers';
import { LED_SOLAR_CORE } from '../../../generated/physics-constants';
import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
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
const BATTERY_ETA = LED_SOLAR_CORE.chargeEfficiency;
const ARRAY_AREA_M2 = HOME_SOLAR.arrayStcW / (1000 * HOME_SOLAR.moduleEfficiency);
const DEG = Math.PI / 180;

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** Sun elevation, rad, at `hour` (0..24). Below the horizon → negative. */
export function sunElevationRad(hour: number): number {
  return Math.sin(((hour - 6) / 12) * Math.PI) * HOME_SOLAR.peakElevationDeg * DEG;
}

/** Sun azimuth from south, rad: −π/2 at sunrise (east), +π/2 at sunset (west). */
function sunAzimuthRad(hour: number): number {
  return ((hour - 12) / 6) * (Math.PI / 2);
}

/** Plane-of-array irradiance, W/m², for a south-facing array at HOME_SOLAR.tiltDeg. */
export function planeOfArrayIrradiance(hour: number, clarity: number): number {
  const el = sunElevationRad(hour);
  if (el <= 0) return 0;
  const ghiNormal = 1000 * Math.pow(Math.sin(el), 0.15) * clamp01(clarity);
  // Sun unit vector (x east→west, y up, z toward south); panel normal tilted toward south.
  const az = sunAzimuthRad(hour);
  const sy = Math.sin(el);
  const sz = Math.cos(el) * Math.cos(az);
  const t = HOME_SOLAR.tiltDeg * DEG;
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
  loadW: number;
  /** + charging, − discharging (at the DC bus, W). */
  batteryW: number;
  /** + importing, − exporting (W). */
  gridW: number;
}

/** One instantaneous balance — exported for tests. */
export function balanceFlows(hour: number, clarity: number, soc: number, loadW: number): HomeSolarFlows {
  const poaWm2 = planeOfArrayIrradiance(hour, clarity);
  const pvW = arrayDcPowerW(poaWm2) * HOME_SOLAR.inverterEfficiency;
  const net = pvW - loadW;
  let batteryW = 0;
  if (net > 0 && soc < HOME_SOLAR.socMax - 1e-6) batteryW = Math.min(net, HOME_SOLAR.batteryMaxW);
  else if (net < 0 && soc > HOME_SOLAR.socMin + 1e-6) batteryW = -Math.min(-net, HOME_SOLAR.batteryMaxW);
  const gridW = loadW + batteryW - pvW;
  return { poaWm2, pvW, loadW, batteryW, gridW };
}

const DT_CLAMP_S = 0.1;

export const stepHomeSolarPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const realDt = Number.isFinite(dt) ? Math.max(0, Math.min(DT_CLAMP_S, dt)) : 0;
  const simDt = realDt * (SIM_SECONDS_PER_DAY / HOME_SOLAR.daySeconds);
  const prevHour = state.homeSolarHour ?? 9;
  let hour = prevHour + simDt / 3600;
  if (hour >= 24) {
    hour -= 24;
    state.homeSolarYieldKwh = 0;
  }
  const clarity = clarityFromDrive(Number.isFinite(drive) ? drive : 1);
  const pinned = state.homeSolarLoadSetpointW;
  const loadW = typeof pinned === 'number' && Number.isFinite(pinned) ? Math.max(0, pinned) : householdLoadW(hour);
  let soc = state.homeSolarSoc ?? 0.5;

  const f = balanceFlows(hour, clarity, soc, loadW);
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
  state.energyLevel = clamp01(f.pvW / HOME_SOLAR.arrayStcW * 0.7 + soc * 0.3);
};

export function createHomeSolarPhysicsState(): Partial<DevicePhysicsState> {
  const state: Partial<DevicePhysicsState> = {
    homeSolarHour: 9,
    homeSolarSoc: 0.5,
    homeSolarLoadSetpointW: null,
    homeSolarYieldKwh: 0,
    homeSolarClarity: -1,
    energyLevel: 0
  };
  stepHomeSolarPhysics(state as DevicePhysicsState, 0, 1);
  return state;
}

// ---- Scene ---------------------------------------------------------------

/** Device-local render units. Mirrored in posHomeSolar (WGSL) / integrateHomeSolar (TS). */
export const HOME_SOLAR_SCENE = Object.freeze({
  panel: [-10, 4, 0] as const,
  inverter: [0, 1.5, 5] as const,
  battery: [9, 0.8, 5] as const,
  house: [0, 1.5, -8] as const,
  grid: [11, 1.5, -8] as const,
  cols: 7,
  rows: 3,
  /** Cell spacing across the slope / down it (a unit cylinder is ≈ 1 wide, 1.6 long). */
  cellPitchX: 1.15,
  cellPitchSlope: 1.75,
  batterySegments: 8,
  batteryPitch: 1.15
});

const SIN45 = Math.SQRT1_2;

/** Rotation about X by `a` (tilts a cylinder's +Y axis toward +Z). */
function aboutX(a: number): number[] {
  return [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
}

/** Quaternion taking +Y to the unit direction (dx, dy, dz). */
function yTo(dx: number, dy: number, dz: number): number[] {
  const len = Math.hypot(dx, dy, dz) || 1;
  const x = dx / len, y = dy / len, z = dz / len;
  if (y > 0.9999) return [0, 0, 0, 1];
  if (y < -0.9999) return [1, 0, 0, 0];
  // axis = Y × d = (z, 0, −x)
  const ax = z, az = -x;
  const al = Math.hypot(ax, az) || 1;
  const ang = Math.acos(Math.max(-1, Math.min(1, y)));
  const s = Math.sin(ang / 2);
  return [(ax / al) * s, 0, (az / al) * s, Math.cos(ang / 2)];
}

function socColor(soc: number): number[] {
  if (soc > 0.5) return [0.25 + (1 - soc) * 1.2, 0.85, 0.35];
  return [0.95, 0.3 + soc * 1.1, 0.2];
}

export interface HomeSolarMeshInput {
  pvN: number;
  soc: number;
  batteryN: number;
  loadN: number;
  gridN: number;
  hour: number;
  time: number;
}

/** A pipe from a to b as a row of small cylinders, glowing with |flow|. */
function pushPipe(out: InstanceArray, a: readonly number[], b: readonly number[], flowN: number, color: number[], segments: number): void {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const rot = yTo(dx, dy, dz);
  const glow = 0.03 + 0.6 * clamp01(Math.abs(flowN));
  for (let i = 0; i < segments; i++) {
    const u = (i + 0.5) / segments;
    out.push(packInstance([a[0] + dx * u, a[1] + dy * u, a[2] + dz * u], MATERIAL_COPPER, rot, color, glow));
  }
}

/**
 * Instance order is the overview LOD prefix: pad, inverter, battery and house
 * first, then the panel cells, then the pipes.
 */
export function buildHomeSolarMesh(m: HomeSolarMeshInput): { cylinders: () => InstanceArray } {
  const S = HOME_SOLAR_SCENE;
  return {
    cylinders: (): InstanceArray => {
      const out: InstanceArray = [];
      out.push(packInstance([0, -0.6, 0], MATERIAL_LAB_BASE, [0, 0, 0, 1], [0.2, 0.22, 0.24], 0.02));
      // Inverter / MPPT: a short stack, its status light follows PV power.
      out.push(packInstance([S.inverter[0], S.inverter[1] - 0.6, S.inverter[2]], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.78, 0.8, 0.84], 0.03));
      out.push(packInstance([S.inverter[0], S.inverter[1] + 0.6, S.inverter[2]], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.3, 0.75 * m.pvN + 0.2, 0.4], 0.1 + 0.5 * m.pvN));
      // Battery bank: cells lit left → right up to SoC; the last lit cell breathes while charging / discharging.
      const lit = m.soc * S.batterySegments;
      const col = socColor(m.soc);
      const active = clamp01(Math.abs(m.batteryN));
      const pulse = 0.5 + 0.5 * Math.sin(m.time * (m.batteryN >= 0 ? 6 : -6));
      for (let i = 0; i < S.batterySegments; i++) {
        const fill = clamp01(lit - i);
        const top = i === Math.min(S.batterySegments - 1, Math.floor(lit));
        const glow = fill > 0 ? 0.15 + 0.35 * fill + (top ? active * 0.4 * pulse : 0) : 0.02;
        const c = fill > 0 ? col : [0.22, 0.24, 0.27];
        const bx = S.battery[0] + (i - (S.batterySegments - 1) / 2) * S.batteryPitch;
        out.push(packInstance([bx, S.battery[1], S.battery[2]], MATERIAL_STRUCTURAL, [0, 0, 0, 1], c, glow));
      }
      // House: walls + a roof ridge; windows glow with the load.
      out.push(packInstance([S.house[0] - 0.7, S.house[1], S.house[2]], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.85, 0.8, 0.7], 0.03));
      out.push(packInstance([S.house[0] + 0.7, S.house[1], S.house[2]], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.85, 0.8, 0.7], 0.03));
      out.push(packInstance([S.house[0], S.house[1] + 1.6, S.house[2]], MATERIAL_STRUCTURAL, [0, 0, SIN45, SIN45], [0.6, 0.25, 0.2], 0.03));
      out.push(packInstance([S.house[0], S.house[1] + 0.4, S.house[2] + 0.7], MATERIAL_STRUCTURAL, [SIN45, 0, 0, SIN45], [1.0, 0.85, 0.5], 0.05 + 0.8 * m.loadN));
      // Grid connection: a pole; its cap glows red importing, green exporting.
      out.push(packInstance([S.grid[0], S.grid[1], S.grid[2]], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.45, 0.4, 0.35], 0.02));
      const gridCol = m.gridN > 0 ? [0.95, 0.35, 0.25] : [0.3, 0.9, 0.45];
      out.push(packInstance([S.grid[0], S.grid[1] + 1.4, S.grid[2]], MATERIAL_STRUCTURAL, [0, 0, SIN45, SIN45], gridCol, 0.05 + 0.6 * clamp01(Math.abs(m.gridN))));
      // Panel array: cells as short discs laid on the tilted plane, facing +Z (south) and up.
      const tilt = HOME_SOLAR.tiltDeg * DEG;
      // Axis down the slope: +Y turned 90° − tilt about X, so the cell lies on the plane.
      const rot = aboutX(Math.PI / 2 - tilt);
      const cellGlow = 0.04 + 0.55 * m.pvN;
      for (let r = 0; r < S.rows; r++) {
        for (let c = 0; c < S.cols; c++) {
          const lx = (c - (S.cols - 1) / 2) * S.cellPitchX;
          const lz = (r - (S.rows - 1) / 2) * S.cellPitchSlope;
          // Lay the grid on the tilted plane: local z rises with tilt.
          const y = S.panel[1] - lz * Math.sin(tilt);
          const z = S.panel[2] + lz * Math.cos(tilt);
          const shimmer = 0.04 * Math.sin(m.time * 1.5 + r * 0.9 + c * 0.7) * m.pvN;
          out.push(packInstance([S.panel[0] + lx, y, z], MATERIAL_STRUCTURAL, rot, [0.08, 0.16 + 0.1 * m.pvN, 0.42 + 0.2 * m.pvN], cellGlow + shimmer));
        }
      }
      // Mount legs.
      for (const sx of [-3, 3]) {
        out.push(packInstance([S.panel[0] + sx, 0.4, S.panel[2] + 2.2], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.55, 0.57, 0.6], 0.02));
        out.push(packInstance([S.panel[0] + sx, 1.6, S.panel[2] - 1.6], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.55, 0.57, 0.6], 0.02));
        out.push(packInstance([S.panel[0] + sx, 0.0, S.panel[2] - 1.6], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.55, 0.57, 0.6], 0.02));
      }
      // Energy pipes (DC: amber, AC: cyan).
      const dc = [1.0, 0.7, 0.25];
      const ac = [0.3, 0.8, 1.0];
      const batteryEnd = [S.battery[0] - (S.batterySegments / 2 + 0.3) * S.batteryPitch, S.battery[1], S.battery[2]];
      pushPipe(out, S.panel, S.inverter, m.pvN, dc, 8);
      pushPipe(out, S.inverter, batteryEnd, m.batteryN, dc, 3);
      pushPipe(out, S.inverter, S.house, m.loadN, ac, 8);
      pushPipe(out, S.house, S.grid, m.gridN, ac, 7);
      return out;
    }
  };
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

export function homeSolarMeshFromState(s: Partial<DevicePhysicsState> | null | undefined, time = 0): { cylinders: () => InstanceArray } {
  const [pvN, batteryN, loadN, gridN] = homeSolarParticleUniforms(s ?? {});
  return buildHomeSolarMesh({ pvN, batteryN, loadN, gridN, soc: s?.homeSolarSoc ?? 0.5, hour: s?.homeSolarHour ?? 9, time });
}

export const HOME_SOLAR_REFERENCES = [
  { title: 'Performance of Photovoltaic Arrays (NOCT cell temperature model)', authors: 'Ross & Smokler, JPL', year: 1986, note: 'T_cell = T_amb + G/800·(NOCT − 20)' },
  { title: 'Solar Engineering of Thermal Processes', authors: 'Duffie & Beckman', year: 2013, note: 'Plane-of-array geometry; isotropic diffuse sky' },
  { title: 'LiFePO4 open-circuit voltage curves', authors: 'manufacturer datasheets', year: 2020, note: 'Flat 3.25–3.33 V/cell plateau; 16 s pack ≈ 51.2 V nominal' }
];

let meshClock = 0;

const homeSolarUpdateMesh: NonNullable<DevicePlugin['updateMesh']> = (instance) => {
  meshClock = typeof performance !== 'undefined' ? performance.now() / 1000 : meshClock + 1 / 60;
  writeMeshCylinders(instance, homeSolarMeshFromState(instance.physicsState, meshClock));
};

const homeSolarComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance) => {
  return instance.physicsState?.energyLevel ?? instance.energyLevel;
};

/** CPU sparks along the pipes (fallback for the GPU particle mode). */
const homeSolarUpdateEffects: NonNullable<DevicePlugin['updateEffects']> = (instance, ctx) => {
  const { budget, pushParticle, time } = ctx;
  const flows = homeSolarParticleUniforms(instance.physicsState ?? {});
  const count = Math.floor(budget * 0.35);
  for (let k = 0; k < count; k++) {
    const pos = homeSolarPacketPosition(k, (k * 0.618) % 1, time, flows);
    if (pos) pushParticle(pos[0], pos[1], pos[2], 2.0 + Math.random());
  }
  return true;
};

/**
 * Energy packet `idx` along one of the four pipes, moving with the flow's sign
 * and at a speed set by its size; null when that pipe carries nothing.
 * Mirrors posHomeSolar in particle-compute.wgsl.
 */
export function homeSolarPacketPosition(
  idx: number,
  phase: number,
  t: number,
  flows: readonly [number, number, number, number] | number[]
): [number, number, number] | null {
  const S = HOME_SOLAR_SCENE;
  const pipe = idx % 4;
  const f = flows[pipe] ?? 0;
  if (Math.abs(f) < 0.01) return null;
  const ends: [readonly number[], readonly number[]][] = [
    [S.panel, S.inverter], [S.inverter, S.battery], [S.inverter, S.house], [S.grid, S.house]
  ];
  const [a, b] = ends[pipe];
  let u = (((phase + t * (0.15 + 0.6 * Math.abs(f))) % 1) + 1) % 1;
  if (f < 0) u = 1 - u;
  const wob = 0.12 * Math.sin(idx * 1.7 + t * 3);
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u + 0.25 + wob, a[2] + (b[2] - a[2]) * u];
}

export const homeSolarPlugin: DevicePlugin = {
  ...catalogIdentity('home-solar'),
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
    homeSolarForecastKwh: { label: 'Day forecast', unit: 'kWh', source: 'sim' }
  },
  meshLayout: {
    cylinders: () => homeSolarMeshFromState(null).cylinders()
  },
  createPhysicsState: createHomeSolarPhysicsState,
  stepPhysics: stepHomeSolarPhysics,
  updateMesh: homeSolarUpdateMesh,
  computeRawEnergy: homeSolarComputeRawEnergy,
  updateEffects: homeSolarUpdateEffects,
  wantsThermalHaze: false
};
