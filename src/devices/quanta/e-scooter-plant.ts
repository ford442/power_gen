/**
 * E-scooter plant — a commuter scooter's energy system, stepped in real time.
 *
 * **Educational energy model, not a design tool.** What it does:
 *
 *   - Vehicle: one point mass (rider + scooter + generator), rolling
 *     resistance Crr·m·g, aero ½ρ·CdA·v², grade m·g·sin θ, and the hub
 *     motor's iron/bearing loss as a constant drag torque. No reverse.
 *   - Hub motor: brushless, as its DC equivalent — back-EMF k_e·ω, phase
 *     resistance R, torque k_t·I (k_t = k_e). Motoring current is the throttle
 *     × I_max, capped by the controller's duty (≤ 98 % of pack voltage) and the
 *     pack's discharge limit. One flat controller efficiency.
 *   - Regen: the brake lever asks for a force; the hub supplies what it can as
 *     a generator (k_t·I_regen / r), limited by its regen current, by the
 *     battery's charge current, by the BMS above 98 % SoC, and faded out at low
 *     speed (no more than the I = k_e·ω / 2R maximum-power current). An extra
 *     braking generator (e-scooter-generators.ts) takes some of the rest; the
 *     friction disc takes whatever is left and turns it into heat.
 *   - Battery: 13s4p NMC, OCV(SoC) piecewise-linear, one series resistance,
 *     coulomb counting with 99 % charge efficiency, a lumped pack temperature
 *     (I²R in, h·A·ΔT out). Motor winding and brake disc have lumped
 *     temperatures too.
 *   - Solar: a deck panel at a flat efficiency behind an MPPT; extra
 *     generators (canopy, stem turbine, regen wheel, crank, range extender)
 *     come from SCOOTER_GENERATORS with their mass, drag and limits.
 *   - Rider: Auto follows a looping 60 s ride (stop, go, downhill, stop sign,
 *     climb) with a P + feed-forward speed controller and a comfortable brake;
 *     the Rider setpoint pins throttle (+) or brake (−) on a flat road.
 *
 * Not modelled: tyre slip, weight transfer, the motor's d-q dynamics and
 * field weakening, inverter switching losses vs load, cell-to-cell spread,
 * pack ageing, cold-weather capacity, wind on the rider. Real time — a full
 * pack lasts hours, so SoC moves by fractions of a percent per ride loop.
 *
 * JS-only (`wasmMode: null`). No DOM, no GPU: unit-testable.
 */

import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { SCOOTER_GENERATORS, scooterGeneratorAt, scooterGeneratorIndex } from './e-scooter-generators';

export const SCOOTER = Object.freeze({
  /** 80 kg rider + 20 kg scooter. */
  massKg: 100,
  wheelRadiusM: 0.127,
  cdA: 0.55,
  crr: 0.012,
  airDensity: 1.2,
  g: 9.81,
  topSpeedKmh: 25,
  // Battery: 13s4p NMC 18650, ≈ 48 V / 14 Ah / 0.67 kWh.
  cellsSeries: 13,
  capacityAh: 14,
  packResistanceOhm: 0.12,
  maxDischargeA: 30,
  maxChargeA: 10,
  socMin: 0.05,
  socRegenCutoff: 0.98,
  chargeEfficiency: 0.99,
  packHeatCapJPerK: 2200,
  packCoolingWPerK: 1.2,
  // Hub motor (BLDC as its DC equivalent): 500 W class, ≈ 34 km/h no-load at 48 V.
  keVsPerRad: 0.63,
  phaseResistanceOhm: 0.18,
  maxMotorA: 30,
  maxRegenA: 15,
  maxDuty: 0.98,
  controllerEfficiency: 0.97,
  ironLossTorqueNm: 0.15,
  motorHeatCapJPerK: 1500,
  motorCoolingWPerK: 3,
  // Brakes: lever travel → up to 4 m/s² for 100 kg.
  maxBrakeForceN: 400,
  /** Auto rider's comfortable brake, fraction of the lever. */
  riderBrakeLimit: 0.35,
  discHeatCapJPerK: 120,
  discCoolingWPerK: 1.5,
  // Deck solar.
  deckAreaM2: 0.09,
  deckEfficiency: 0.21,
  mpptEfficiency: 0.95,
  autoIrradianceWm2: 800,
  /** Lights, display, controller standby. */
  accessoryW: 6,
  ambientC: 25,
  riderGainPerMps: 0.45
});

/** NMC cell OCV, V, at SoC breakpoints. */
const OCV_SOC = [0, 0.05, 0.1, 0.2, 0.5, 0.8, 0.9, 1];
const OCV_CELL = [3.0, 3.3, 3.45, 3.55, 3.7, 3.95, 4.05, 4.2];

/** Auto ride: [segment end s, target speed / top speed, grade (rise/run)]. */
export const SCOOTER_RIDE: readonly (readonly [number, number, number])[] = Object.freeze([
  [3, 0, 0],
  [16, 1, 0],
  [26, 1, -0.06],
  [34, 0.7, 0],
  [41, 0, 0],
  [44, 0, 0],
  [56, 0.6, 0.05],
  [60, 0, 0]
]);
export const SCOOTER_RIDE_PERIOD_S = SCOOTER_RIDE[SCOOTER_RIDE.length - 1][0];

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const clamp01 = (x: number): number => clamp(x, 0, 1);
const finite = (x: unknown, fallback: number): number => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);

/** Pack open-circuit voltage, V. */
export function scooterOcvV(soc: number): number {
  const s = clamp01(soc);
  let i = 1;
  while (i < OCV_SOC.length - 1 && s > OCV_SOC[i]) i++;
  const u = (s - OCV_SOC[i - 1]) / (OCV_SOC[i] - OCV_SOC[i - 1]);
  return (OCV_CELL[i - 1] + (OCV_CELL[i] - OCV_CELL[i - 1]) * u) * SCOOTER.cellsSeries;
}

/** Ride segment at cycle time `t`: target speed fraction and grade. */
export function scooterRideAt(t: number): { vFrac: number; grade: number } {
  const tt = ((t % SCOOTER_RIDE_PERIOD_S) + SCOOTER_RIDE_PERIOD_S) % SCOOTER_RIDE_PERIOD_S;
  for (const [end, vFrac, grade] of SCOOTER_RIDE) if (tt < end) return { vFrac, grade };
  return { vFrac: 0, grade: 0 };
}

/** Road load at speed v on grade, N (aero + rolling + iron + gravity). */
export function scooterRoadLoadN(v: number, grade: number, massKg: number = SCOOTER.massKg, cdA: number = SCOOTER.cdA): number {
  const theta = Math.atan(grade);
  return 0.5 * SCOOTER.airDensity * cdA * v * v
    + (v > 0.01 ? SCOOTER.crr * massKg * SCOOTER.g * Math.cos(theta) + SCOOTER.ironLossTorqueNm / SCOOTER.wheelRadiusM : 0)
    + massKg * SCOOTER.g * Math.sin(theta);
}

export interface HubResult {
  /** Phase current, A (+ motoring, − generating). */
  currentA: number;
  /** Force at the tyre, N (+ forward). */
  forceN: number;
  /** Power at the controller's battery side, W (+ drawn, − delivered). */
  busW: number;
  /** Copper heat in the winding, W. */
  copperW: number;
}

/**
 * The hub as a motor (`cmd` > 0, throttle) or a generator (`brakeN` > 0, the
 * force asked of it). Exported for tests.
 */
export function scooterHub(cmd: number, brakeN: number, v: number, packV: number, chargeHeadroomW: number, maxBusW: number): HubResult {
  const { keVsPerRad: ke, phaseResistanceOhm: R, wheelRadiusM: r, controllerEfficiency: eta } = SCOOTER;
  const omega = Math.max(0, v) / r;
  const emf = ke * omega;
  if (cmd > 0) {
    const iVolt = Math.max(0, (SCOOTER.maxDuty * packV - emf) / R);
    let i = Math.min(cmd * SCOOTER.maxMotorA, iVolt);
    let pm = emf * i + i * i * R;
    if (pm / eta > maxBusW && pm > 0) {
      // Solve emf·i + R·i² = maxBusW·η for i (pack discharge limit).
      const target = Math.max(0, maxBusW * eta);
      i = (-emf + Math.sqrt(emf * emf + 4 * R * target)) / (2 * R);
      pm = emf * i + i * i * R;
    }
    return { currentA: i, forceN: (ke * i) / r, busW: pm / eta, copperW: i * i * R };
  }
  if (brakeN > 0 && omega > 0) {
    let i = Math.min((brakeN * r) / ke, SCOOTER.maxRegenA, emf / (2 * R));
    let pe = emf * i - i * i * R;
    const headroom = Math.max(0, chargeHeadroomW) / eta;
    if (pe > headroom) {
      // Back off to the current that delivers exactly the headroom (smaller root).
      const disc = emf * emf - 4 * R * headroom;
      i = disc > 0 ? (emf - Math.sqrt(disc)) / (2 * R) : emf / (2 * R);
      pe = emf * i - i * i * R;
    }
    if (i <= 0) return { currentA: 0, forceN: 0, busW: 0, copperW: 0 };
    return { currentA: -i, forceN: -(ke * i) / r, busW: -pe * eta, copperW: i * i * R };
  }
  return { currentA: 0, forceN: 0, busW: 0, copperW: 0 };
}

/** Pack current, A (+ charging), for a charge power P at the terminals (P = V·I, V = OCV + I·R). */
export function scooterPackCurrentA(ocv: number, chargeW: number): number {
  const R = SCOOTER.packResistanceOhm;
  const disc = ocv * ocv + 4 * R * chargeW;
  return (-ocv + Math.sqrt(Math.max(0, disc))) / (2 * R);
}

/** Rider command −1 (full brake) … +1 (full throttle). */
function riderCommand(v: number, vTarget: number, grade: number, massKg: number, cdA: number): number {
  if (vTarget <= 0 && v < 0.3) return -SCOOTER.riderBrakeLimit * 0.5;
  const ff = scooterRoadLoadN(vTarget, grade, massKg, cdA) / ((SCOOTER.keVsPerRad * SCOOTER.maxMotorA) / SCOOTER.wheelRadiusM);
  const cmd = SCOOTER.riderGainPerMps * (vTarget - v) + (vTarget > 0 ? ff : 0);
  if (cmd > -0.03 && cmd < 0) return 0;
  return clamp(cmd, -SCOOTER.riderBrakeLimit, 1);
}

const DT_CLAMP_S = 0.1;
const SUBSTEP_S = 0.02;

function substep(s: DevicePhysicsState, dt: number, drive: number): void {
  const gen = scooterGeneratorAt(s.scooterGeneratorSetpoint);
  const massKg = SCOOTER.massKg + gen.extraMassKg;
  const cdA = SCOOTER.cdA + gen.extraCdA;
  let v = finite(s.scooterSpeedMps, 0);
  let soc = finite(s.scooterSoc, 0.6);

  // Rider.
  const pinned = s.scooterRiderSetpoint;
  let cmd: number;
  let grade = 0;
  if (typeof pinned === 'number' && Number.isFinite(pinned)) {
    cmd = clamp(pinned, -1, 1);
  } else {
    const cycleS = (finite(s.scooterCycleS, 0) + dt) % SCOOTER_RIDE_PERIOD_S;
    s.scooterCycleS = cycleS;
    const seg = scooterRideAt(cycleS);
    grade = seg.grade;
    const vTop = (SCOOTER.topSpeedKmh / 3.6) * clamp01(drive);
    cmd = riderCommand(v, seg.vFrac * vTop, grade, massKg, cdA);
  }
  const throttle = soc > SCOOTER.socMin ? Math.max(0, cmd) : 0;
  const brakeDemandN = Math.max(0, -cmd) * SCOOTER.maxBrakeForceN;

  // Sources and limits at the bus.
  const pinnedSun = s.scooterSunSetpointWm2;
  const irradiance = typeof pinnedSun === 'number' && Number.isFinite(pinnedSun) ? Math.max(0, pinnedSun) : SCOOTER.autoIrradianceWm2;
  const ocv = scooterOcvV(soc);
  const solarW = soc < 0.999 ? irradiance * SCOOTER.deckAreaM2 * SCOOTER.deckEfficiency * SCOOTER.mpptEfficiency : 0;
  const chargeLimitW = soc < SCOOTER.socRegenCutoff ? SCOOTER.maxChargeA * ocv : 0;
  const maxBusW = SCOOTER.maxDischargeA * (ocv - SCOOTER.maxDischargeA * SCOOTER.packResistanceOhm) + solarW - SCOOTER.accessoryW;

  const hub = scooterHub(throttle, brakeDemandN, v, ocv, chargeLimitW + SCOOTER.accessoryW - solarW, maxBusW);
  const hubBrakeN = Math.max(0, -hub.forceN);
  const genOut = gen.step({
    vMps: v,
    irradianceWm2: irradiance,
    brakeDemandN: Math.max(0, brakeDemandN - hubBrakeN),
    // What the pack can still take once the deck, the accessories and the hub are counted.
    chargeHeadroomW: Math.max(0, chargeLimitW + SCOOTER.accessoryW + hub.busW - solarW),
    throttle,
    soc,
    dt
  }, s);
  // What the generators could not take goes to the friction disc (round-off below 1 µN is none).
  const unmetN = brakeDemandN - hubBrakeN - genOut.brakeN;
  const frictionN = unmetN > 1e-6 ? unmetN : 0;

  // Vehicle.
  const resistN = scooterRoadLoadN(v, grade, massKg, cdA) + genOut.dragN;
  const driveN = hub.forceN - genOut.brakeN;
  let a = (driveN - resistN) / massKg;
  // Friction brake can stop the scooter but never push it backwards.
  const vFree = v + a * dt;
  const frictionDv = (frictionN / massKg) * dt;
  let brakeHeatW = frictionN * v;
  if (vFree - frictionDv < 0) {
    if (vFree <= 0) {
      // Even with no friction the road load would stop it (or a hill would roll it back): hold.
      a = 0;
      v = 0;
      brakeHeatW = 0;
    } else {
      // The disc absorbs what kinetic energy is left inside this step.
      brakeHeatW = (0.5 * massKg * vFree * vFree) / dt;
      v = 0;
    }
  } else {
    v = vFree - frictionDv;
  }

  // Battery.
  const busW = hub.busW + SCOOTER.accessoryW - solarW - genOut.busW;
  let chargeW = -busW;
  if (chargeW > 0 && soc >= 0.999) chargeW = 0;
  const iPack = scooterPackCurrentA(ocv, chargeW);
  const vTerm = ocv + iPack * SCOOTER.packResistanceOhm;
  const ah = (iPack > 0 ? iPack * SCOOTER.chargeEfficiency : iPack) * dt / 3600;
  soc = clamp01(soc + ah / SCOOTER.capacityAh);

  // Lumped temperatures.
  const amb = SCOOTER.ambientC;
  const packT = finite(s.scooterBatteryTempC, amb);
  const motorT = finite(s.scooterMotorTempC, amb);
  const discT = finite(s.scooterDiscTempC, amb);
  const ironW = v > 0.01 ? SCOOTER.ironLossTorqueNm * (v / SCOOTER.wheelRadiusM) : 0;
  s.scooterBatteryTempC = packT + ((iPack * iPack * SCOOTER.packResistanceOhm - SCOOTER.packCoolingWPerK * (packT - amb)) * dt) / SCOOTER.packHeatCapJPerK;
  s.scooterMotorTempC = motorT + ((hub.copperW + ironW - SCOOTER.motorCoolingWPerK * (motorT - amb)) * dt) / SCOOTER.motorHeatCapJPerK;
  s.scooterDiscTempC = discT + ((brakeHeatW - SCOOTER.discCoolingWPerK * (discT - amb)) * dt) / SCOOTER.discHeatCapJPerK;

  // Trip accounting.
  const regenBusW = Math.max(0, -hub.busW) + (genOut.brakeN > 0 ? genOut.busW : 0);
  const brakeAbsorbedW = (hubBrakeN + genOut.brakeN) * Math.max(0, v) + brakeHeatW;
  s.scooterDistanceM = finite(s.scooterDistanceM, 0) + v * dt;
  s.scooterNetWh = finite(s.scooterNetWh, 0) + (-chargeW * dt) / 3600;
  s.scooterRecoveredWh = finite(s.scooterRecoveredWh, 0) + (regenBusW * dt) / 3600;
  s.scooterBrakeJ = finite(s.scooterBrakeJ, 0) + brakeAbsorbedW * dt;

  s.scooterSpeedMps = v;
  s.scooterSoc = soc;
  s.scooterRiderCmd = cmd;
  s.scooterGradePct = grade * 100;
  s.scooterIrradianceWm2 = irradiance;
  s.scooterGeneratorIndex = scooterGeneratorIndex(gen.key);
  s.scooterBatteryV = vTerm;
  s.scooterBatteryA = iPack;
  s.scooterBatteryW = chargeW;
  s.scooterMotorA = hub.currentA;
  s.scooterMotorW = hub.busW;
  s.scooterRegenW = regenBusW;
  s.scooterSolarW = solarW;
  s.scooterAuxW = genOut.busW;
  s.scooterAuxDragW = genOut.dragN * v;
  s.scooterBrakeHeatW = brakeHeatW;
  s.scooterFrictionN = frictionN;
}

export const stepScooterPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const s = state;
  const total = Number.isFinite(dt) ? clamp(dt, 0, DT_CLAMP_S) : 0;
  const d = Number.isFinite(drive) ? drive : 0;
  const n = Math.max(1, Math.ceil(total / SUBSTEP_S));
  for (let i = 0; i < n; i++) substep(s, total / n, d);
  const distKm = finite(s.scooterDistanceM, 0) / 1000;
  s.scooterWhPerKm = distKm > 0.05 ? finite(s.scooterNetWh, 0) / distKm : 0;
  const brakeJ = finite(s.scooterBrakeJ, 0);
  s.scooterRegenEff = brakeJ > 50 ? clamp01((finite(s.scooterRecoveredWh, 0) * 3600) / brakeJ) : 0;
  s.scooterSpeedKmh = finite(s.scooterSpeedMps, 0) * 3.6;
  const busMag = Math.abs(finite(s.scooterMotorW, 0)) + finite(s.scooterSolarW, 0) + finite(s.scooterAuxW, 0);
  s.energyLevel = clamp01((busMag / 800) * 0.7 + finite(s.scooterSoc, 0) * 0.3);
};

export function createScooterPhysicsState(): Partial<DevicePhysicsState> {
  const state: Partial<DevicePhysicsState> = {
    scooterSpeedMps: 0,
    scooterSoc: 0.6,
    scooterCycleS: 0,
    scooterRiderSetpoint: null,
    scooterSunSetpointWm2: null,
    scooterGeneratorSetpoint: null,
    scooterBatteryTempC: SCOOTER.ambientC,
    scooterMotorTempC: SCOOTER.ambientC,
    scooterDiscTempC: SCOOTER.ambientC,
    scooterDistanceM: 0,
    scooterNetWh: 0,
    scooterRecoveredWh: 0,
    scooterBrakeJ: 0,
    scooterIceOn: false,
    scooterFuelG: 0,
    energyLevel: 0
  };
  stepScooterPhysics(state as DevicePhysicsState, 0, 0);
  return state;
}

/**
 * The four packet flows: deck solar (0..1), generator (index + 0..0.99),
 * battery (−1..1, + charging), hub (−1..1, + motoring).
 */
export function scooterParticleUniforms(
  s: Partial<Pick<DevicePhysicsState, 'scooterSolarW' | 'scooterAuxW' | 'scooterGeneratorIndex' | 'scooterBatteryW' | 'scooterMotorW'>>
): [number, number, number, number] {
  const gi = clamp(Math.round(s.scooterGeneratorIndex ?? 0), 0, SCOOTER_GENERATORS.length - 1);
  return [
    clamp01((s.scooterSolarW ?? 0) / 40),
    gi + Math.min(0.99, Math.max(0, (s.scooterAuxW ?? 0) / 400)),
    clamp((s.scooterBatteryW ?? 0) / 600, -1, 1),
    clamp((s.scooterMotorW ?? 0) / 800, -1, 1)
  ];
}
