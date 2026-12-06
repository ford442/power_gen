/**
 * CPU fallback for passes/particle-compute.wgsl particle integration.
 * Mirrors the WGSL Particle struct: pos(3), phase, vel(3), aux — 8 floats / 32 bytes.
 *
 * WebGPU compute → this module on WebGL2 path.
 */

import { ValidatedConstants } from '../../ValidatedConstants';
import { HERON_CONSTANTS, PHYSICAL_CONSTANTS } from '../../../generated/physics-constants';
import { stepKelvinDrops, type KelvinDropTally } from '../../physics/kelvin-dropper';
import { simRandom } from '../../telemetry/deterministic-rng.js';
import { VDG_V_BREAK } from '../../devices/quanta/van-de-graaff';
import { HALL } from '../../devices/quanta/hall-effect';
import { RING } from '../../devices/quanta/jumping-ring';
import { dropTubeParticleUniforms } from '../../devices/quanta/drop-tube';
import { homeSolarParticleUniforms, homeSolarPacketPosition, HOME_SOLAR_SCENE } from '../../devices/quanta/home-solar';
import { scooterParticleUniforms, scooterPacketPosition, SCOOTER_PIPES } from '../../devices/quanta/e-scooter-paths';
import {
  integrateMagLev,
  integrateHomopolar,
  integratePulseCoil,
  integrateHalbach,
  integrateMHD,
  integratePeltier,
  integrateTransformer,
  integrateVdg,
  integrateHall,
  integrateLorentzSled,
  integrateJumpingRing,
  integrateDropTube
} from './particle-orbits';

const TAU = Math.PI * 2;

export type DeviceSeedId = 'seg' | 'maglev' | 'homopolar' | 'solar' | 'peltier' | string;

/** Uniforms passed to stepParticles — mirrors WGSL particle compute bindings. */
export interface ParticleUniforms {
  time: number;
  mode: number;
  particleCount: number;
  dt: number;
  segOmega: number;
  heronVExit: number;
  /** Scene height of the Heron nozzle mouth (the layout's `flow.apexY`); the classic preset's when absent. */
  heronNozzleY?: number;
  /** @deprecated the old "upward acceleration" fudge; the drops read `kelvinVolts`. */
  kelvinE?: number;
  kelvinVoltageN?: number;
  /** Kelvin: the plant's drive (the tips' flow) and what the rings stand at, V (plant voltage + coupled seed). */
  kelvinDrive?: number;
  kelvinVolts?: number;
  /** Kelvin: running totals of drops landed / missed, added to by each step. */
  kelvinTally?: KelvinDropTally;
  solarN2: number;
  corona: number;
  simClock: number;
  speedMult: number;
  /** Maglev plugin fields (mode 6) */
  maglevGap?: number;
  maglevFieldT?: number;
  /** Pulse-coil plugin fields (mode 7) */
  pulseCoilCurrentA?: number;
  pulseCoilBPeakT?: number;
  pulseCoilArmatureM?: number;
  /** Homopolar plugin fields (mode 8) */
  homopolarRpm?: number;
  homopolarEmfV?: number;
  homopolarAngle?: number;
  /** Halbach viz plugin fields (mode 9) */
  halbachSegmentCount?: number;
  halbachPeakBT?: number;
  /** Peltier (mode 4) / MHD (mode 5) */
  peltierDeltaT?: number;
  peltierCOP?: number;
  /** Air-parcel drift beside the sink / the cold block, fractional (peltier-mesh.ts advancePeltierAir). */
  peltierAirSink?: number;
  peltierAirBlock?: number;
  mhdFlowU?: number;
  mhdBFieldT?: number;
  /** Hartmann number, not normalised — the profile the parcels follow. */
  mhdHartmann?: number;
  /** Centre-line transits, fractional part (devices/core/mhd-parcels.ts). */
  mhdTravel?: number;
  /** Transformer (mode 10) */
  transformerIpA?: number;
  transformerIsA?: number;
  transformerFluxN?: number;
  /** Van de Graaff (mode 12) */
  vdgVoltage?: number;
  vdgSparkHz?: number;
  /** Hall-effect bench (mode 13) */
  hallCurrent?: number;
  hallFieldT?: number;
  /** Lorentz rail sled (mode 14) */
  lorentzSledVms?: number;
  lorentzCurrentA?: number;
  lorentzFieldT?: number;
  lorentzPositionM?: number;
  /** Thomson jumping ring (mode 15) */
  ringHeightM?: number;
  ringCurrentA?: number;
  ringCouplingK?: number;
  /** Lenz drop tube (mode 16) */
  dropTubeDepthM?: number;
  dropTubeVMps?: number;
  dropTubeEddyIA?: number;
  dropTubeEddyTrailIA?: number;
  /** Home solar (mode 17) */
  homeSolarPvW?: number;
  homeSolarBatteryW?: number;
  homeSolarLoadW?: number;
  homeSolarGridW?: number;
  /** E-scooter (mode 18) */
  scooterSolarW?: number;
  scooterAuxW?: number;
  scooterGeneratorIndex?: number;
  scooterBatteryW?: number;
  scooterMotorW?: number;
}

interface SpawnParticle {
  pos: [number, number, number];
  phase: number;
  vel: [number, number, number];
  aux: number;
}

function hash1(n: number): number {
  return ((Math.sin(n * 78.233 + 12.9898) * 43758.5453) % 1 + 1) % 1;
}

function rnd(idx: number, salt: number, simClock: number): number {
  return hash1(idx * 0.1031 + salt * 1.7 + simClock * 0.37);
}

function segRingRadius(idx: number): number {
  const z = idx % 3;
  if (z === 0) return 3.5;
  if (z === 1) return 5.5;
  return 7.5;
}

function fresnelReflectance(cosI: number, n2: number): number {
  const n1 = 1.0;
  const ci = Math.max(0, Math.min(1, cosI));
  const sinI = Math.sqrt(Math.max(0, 1 - ci * ci));
  const sinT = (n1 / n2) * sinI;
  if (sinT >= 1.0) return 1.0;
  const ct = Math.sqrt(Math.max(0, 1 - sinT * sinT));
  const rs = (n1 * ci - n2 * ct) / (n1 * ci + n2 * ct);
  const rp = (n1 * ct - n2 * ci) / (n1 * ct + n2 * ci);
  return Math.max(0, Math.min(1, 0.5 * (rs * rs + rp * rp)));
}

function spawnSEG(idx: number, u: ParticleUniforms): SpawnParticle {
  const R = segRingRadius(idx);
  const a = rnd(idx, 1, u.simClock) * TAU;
  const y = (rnd(idx, 2, u.simClock) - 0.5) * 1.6;
  const vT = u.segOmega * R * 1.2;
  return {
    pos: [Math.cos(a) * R, y, Math.sin(a) * R],
    phase: rnd(idx, 3, u.simClock),
    vel: [-Math.sin(a) * vT, 0, Math.cos(a) * vT],
    aux: 0
  };
}

/** Scene units per metre on the Heron bench (physics/constants.json `heron.metresPerSceneUnit`). */
const HERON_SCENE_PER_M = 1 / HERON_CONSTANTS.METRES_PER_SCENE_UNIT;
/** Gravity on the Heron bench in scene units: SI over the bench scale, no fudge. */
const HERON_GRAV = PHYSICAL_CONSTANTS.G * HERON_SCENE_PER_M;
/** Nozzle mouth when the layout does not say (the `classic` preset's). */
const HERON_NOZZLE_Y = 6.1;
/** Exit speed below which the nozzle only dribbles, m/s (HERON_MIN_JET_MS in fluids/heron-liquid.ts). */
const HERON_MIN_JET_MS = 0.2;
/** A droplet is back at the basin this far under the nozzle mouth, scene units. */
const HERON_BASIN_DROP = 0.35;
/** A returned droplet waits in the nozzle this fraction of a flight (2v/g) on average, and at least… */
const HERON_WAIT_FRACTION = 0.25;
/** …this long, s. */
const HERON_MIN_WAIT_S = 0.05;
/** Where a waiting droplet is kept, scene units under the nozzle mouth: far outside any view. */
export const HERON_PARK_DROP = 1e4;

/** Height of the droplets' apex above the nozzle, scene units, for an exit speed in m/s: v²/2g over the bench scale. */
export function heronDropletApex(vExitMS: number): number {
  return ((vExitMS * vExitMS) / (2 * PHYSICAL_CONSTANTS.G)) * HERON_SCENE_PER_M;
}

function spawnHeron(idx: number, u: ParticleUniforms): SpawnParticle {
  // A droplet leaves the nozzle at the plant's exit speed (m/s → scene units/s),
  // within the nozzle's bore, with a few percent of that speed sideways so
  // the stream fans instead of falling back down its own line.
  const ang = rnd(idx, 1, u.simClock) * TAU;
  const rad = rnd(idx, 2, u.simClock) * 0.03;
  const v = Math.max(0, u.heronVExit) * HERON_SCENE_PER_M;
  const side = 0.06 * v * rnd(idx, 4, u.simClock);
  return {
    pos: [Math.cos(ang) * rad, u.heronNozzleY ?? HERON_NOZZLE_Y, Math.sin(ang) * rad],
    phase: rnd(idx, 3, u.simClock),
    vel: [Math.cos(ang) * side, v, Math.sin(ang) * side],
    aux: 0
  };
}

function spawnSolar(idx: number, u: ParticleUniforms): SpawnParticle {
  const ledIdx = idx % 6;
  const ledX = (ledIdx - 2.5) * 1.6;
  const led: [number, number, number] = [ledX, 3.5, 1.5];
  const panel: [number, number, number] = [
    (rnd(idx, 1, u.simClock) - 0.5) * 9.0,
    0.05,
    (rnd(idx, 2, u.simClock) - 0.5) * 9.0
  ];
  const dx = panel[0] - led[0];
  const dy = panel[1] - led[1];
  const dz = panel[2] - led[2];
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  return {
    pos: [...led],
    phase: rnd(idx, 3, u.simClock),
    vel: [dx / len * 6, dy / len * 6, dz / len * 6],
    aux: 0
  };
}


/**
 * Advance particle buffer in-place (8 floats per particle).
 */
export function stepParticles(particles: Float32Array, u: ParticleUniforms): void {
  const count = Math.min(u.particleCount, particles.length / 8);
  const dt = u.dt;
  const mode = u.mode;

  if (mode >= 1.5 && mode < 2.5) {
    // Kelvin: the dropper's drops — gravity and the field of its four
    // conductors, in SI (physics/kelvin-dropper.ts). The whole buffer at once:
    // a tip shares its release rate among the drops waiting in it.
    stepKelvinDrops(particles, count, {
      dt,
      drive: u.kelvinDrive ?? 0,
      volts: u.kelvinVolts ?? 0,
      simClock: u.simClock,
      tally: u.kelvinTally
    });
    return;
  }

  for (let idx = 0; idx < count; idx++) {
    const base = idx * 8;
    let px = particles[base];
    let py = particles[base + 1];
    let pz = particles[base + 2];
    const phase = particles[base + 3];
    let vx = particles[base + 4];
    let vy = particles[base + 5];
    let vz = particles[base + 6];
    let aux = particles[base + 7];

    if (mode < 0.5) {
      const R = segRingRadius(idx);
      const rx = px;
      const rz = pz;
      const r = Math.max(Math.sqrt(rx * rx + rz * rz), 1e-4);
      const radialX = rx / r;
      const radialZ = rz / r;
      const tangentX = -radialZ;
      const tangentZ = radialX;
      const vTan = vx * tangentX + vz * tangentZ;
      const vRad = vx * radialX + vz * radialZ;
      const vTarget = u.segOmega * R * 1.2;
      const aTan = (vTarget - vTan) * 3.0;
      const aRad = -(r - R) * 26.0 - vRad * 4.0;
      const aY = -py * 9.0 - vy * 3.0;
      const aX = tangentX * aTan + radialX * aRad;
      const aZ = tangentZ * aTan + radialZ * aRad;
      const turb1 = Math.sin(u.simClock * 7.3 + phase * 31.4) * 0.045;
      const turb2 = Math.cos(u.simClock * 11.7 + phase * 17.8) * 0.032;
      const turb3 = Math.sin(u.simClock * 5.1 + phase * 43.2) * 0.028;
      const turbX = turb1 + turb2 * radialX;
      const turbZ = turb1 * radialZ - turb2;
      const corona = u.corona || 0;
      vx += (aX + turbX * corona) * dt;
      vy += (aY + turb3 * corona) * dt;
      vz += (aZ + turbZ * corona) * dt;
      px += vx * dt;
      py += vy * dt;
      pz += vz * dt;
      if (r < 1.0 || r > 11.0 || Math.abs(py) > 5.0) {
        const s = spawnSEG(idx, u);
        px = s.pos[0]; py = s.pos[1]; pz = s.pos[2];
        particles[base + 3] = s.phase;
        vx = s.vel[0]; vy = s.vel[1]; vz = s.vel[2];
        aux = s.aux;
      }
    } else if (mode < 1.5) {
      // Heron: ballistic in SI, drawn in scene units. No drag — each droplet
      // is on its own, so it rises exactly v²/2g (heronDropletApex).
      // `aux` is 1 in flight and 0 while a droplet waits in the nozzle.
      const nozzleY = u.heronNozzleY ?? HERON_NOZZLE_Y;
      if (aux !== 0) {
        vy -= HERON_GRAV * dt;
        px += vx * dt;
        py += vy * dt;
        pz += vz * dt;
        // Back at the basin, just under the nozzle.
        if (py < nozzleY - HERON_BASIN_DROP || Math.abs(px) > 6.0 || Math.abs(pz) > 6.0) aux = 0;
      }
      if (aux === 0) {
        // The nozzle lets waiting droplets go at random moments, on average
        // HERON_WAIT_FRACTION of a flight after they came back. Droplets that
        // all left on one frame would, with no drag to spread them, rise and
        // fall as one sheet for ever; the random wait pulls any such pulse
        // apart within a couple of flights. Below a dribble nothing leaves.
        const v = Math.max(0, u.heronVExit) * HERON_SCENE_PER_M;
        const meanWait = Math.max(HERON_MIN_WAIT_S, (HERON_WAIT_FRACTION * 2 * v) / HERON_GRAV);
        const leaves = u.heronVExit >= HERON_MIN_JET_MS && dt > 0
          && rnd(idx, 5, u.simClock) < 1 - Math.exp(-dt / meanWait);
        if (leaves) {
          const s = spawnHeron(idx, u);
          particles[base + 3] = s.phase;
          vx = s.vel[0]; vy = s.vel[1]; vz = s.vel[2];
          // It left at some moment within this step, not on its edge: without
          // this the stream is drawn as one band per frame.
          const tau = rnd(idx, 6, u.simClock) * dt;
          px = s.pos[0] + vx * tau;
          py = s.pos[1] + vy * tau - 0.5 * HERON_GRAV * tau * tau;
          pz = s.pos[2] + vz * tau;
          vy -= HERON_GRAV * tau;
          aux = 1;
        } else {
          // Waiting: inside the riser, out of the picture.
          px = 0; py = nozzleY - HERON_PARK_DROP; pz = 0;
          vx = 0; vy = 0; vz = 0;
        }
      }
    } else if (mode < 3.5) {
      px += vx * dt;
      py += vy * dt;
      pz += vz * dt;
      if (aux < 0.5 && py <= 0.06 && vy < 0) {
        const vlen = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
        const cosI = Math.max(0, Math.min(1, -vy / vlen));
        const Rf = fresnelReflectance(cosI, u.solarN2);
        if (rnd(idx, 7, u.simClock) < Rf) {
          py = 0.07;
          vy = -vy;
          aux = 1.0;
        } else {
          const s = spawnSolar(idx, u);
          px = s.pos[0]; py = s.pos[1]; pz = s.pos[2];
          particles[base + 3] = s.phase;
          vx = s.vel[0]; vy = s.vel[1]; vz = s.vel[2];
          aux = s.aux;
        }
      } else if (aux > 0.5 && py > 3.6) {
        const s = spawnSolar(idx, u);
        px = s.pos[0]; py = s.pos[1]; pz = s.pos[2];
        particles[base + 3] = s.phase;
        vx = s.vel[0]; vy = s.vel[1]; vz = s.vel[2];
        aux = s.aux;
      }
    } else if (mode < 4.5) {
      const pos = integratePeltier({ phase }, idx, u.time, u.peltierAirSink ?? 0, u.peltierAirBlock ?? 0);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode < 5.5) {
      const pos = integrateMHD(idx, u.mhdTravel ?? 0, u.mhdHartmann ?? 0);
      px = pos[0]; py = pos[1]; pz = pos[2];
      // Normalised speed u/u(0) along the duct: the WebGL2 shader tints by it.
      vx = pos[3]; vy = 0; vz = 0;
    } else if (mode >= 18.0) {
      // Mirrors posScooter in particle-compute.wgsl.
      const pos = scooterPacketPosition(idx, phase, u.time, scooterParticleUniforms(u)) ?? [...SCOOTER_PIPES.controller];
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 17.0) {
      // Mirrors posHomeSolar in particle-compute.wgsl.
      const pos = homeSolarPacketPosition(idx, phase, u.time, homeSolarParticleUniforms(u)) ?? [...HOME_SOLAR_SCENE.inverter];
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 16.0) {
      const [travelN, vN, aheadN, behindN] = dropTubeParticleUniforms(u);
      const pos = integrateDropTube({ phase }, idx, u.time, travelN, vN, aheadN, behindN);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 15.0) {
      const irN = Math.min(1, Math.abs(u.ringCurrentA ?? 0) / RING.iRingMaxA);
      const hN = Math.min(1, (u.ringHeightM ?? 0) / RING.poleHeightM);
      const kN = Math.min(1, (u.ringCouplingK ?? 0) / RING.couplingK0);
      const pos = integrateJumpingRing({ phase }, idx, u.time, irN, hN, kN);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 14.0) {
      // 22 / 2 / 1.2 mirror LORENTZ.iMaxA / railLengthM / fieldTMax in
      // devices/quanta/lorentz-sled.ts.
      const iN = Math.min(1, Math.abs(u.lorentzCurrentA ?? 0) / 22);
      const posN = (((u.lorentzPositionM ?? 0) % 2) + 2) % 2 / 2;
      const bN = Math.min(1, (u.lorentzFieldT ?? 0) / 1.2);
      const pos = integrateLorentzSled({ phase }, idx, u.time, iN, posN, bN);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 13.0) {
      const iN = Math.min(1, (u.hallCurrent ?? 0) / HALL.iMaxA);
      const bN = Math.min(1, (u.hallFieldT ?? 0) / HALL.bMaxT);
      const pos = integrateHall({ phase }, idx, u.time, iN, bN);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 12.0) {
      const chargeN = Math.min(1, (u.vdgVoltage ?? 0) / VDG_V_BREAK);
      const sparkGlow = (u.vdgSparkHz ?? 0) > 0 ? 1 : 0;
      const pos = integrateVdg({ phase }, idx, u.time, chargeN, sparkGlow);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 10.0) {
      const ipN = Math.min(1, Math.abs(u.transformerIpA ?? 0) / 4);
      const isN = Math.min(1, Math.abs(u.transformerIsA ?? 0) / 3);
      const fluxN = u.transformerFluxN ?? 0.3;
      const pos = integrateTransformer({ phase }, idx, u.time, ipN, isN, fluxN);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 9.0) {
      const segN = u.halbachSegmentCount ?? 8;
      const peakB = Math.min(1, (u.halbachPeakBT ?? 0) / 0.8);
      const pos = integrateHalbach({ phase }, idx, u.time, segN, peakB);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 8.0) {
      const rpmN = (u.homopolarRpm ?? 0) / 3600;
      const emfN = Math.min(1, (u.homopolarEmfV ?? 0) / 2);
      const pos = integrateHomopolar({ phase }, idx, u.time, rpmN, emfN, u.homopolarAngle ?? 0);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 7.0) {
      const iN = Math.min(1, Math.abs(u.pulseCoilCurrentA ?? 0) / 80);
      const bN = Math.min(1, (u.pulseCoilBPeakT ?? 0) / 1.5);
      const travelN = Math.min(1, (u.pulseCoilArmatureM ?? 0) / 0.12);
      const pos = integratePulseCoil({ phase }, idx, u.time, iN, bN, travelN);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else if (mode >= 6.0) {
      const gap = u.maglevGap ?? 0.018;
      const field = u.maglevFieldT ?? 0.5;
      const pos = integrateMagLev({ phase }, idx, u.time, gap, field);
      px = pos[0]; py = pos[1]; pz = pos[2];
    } else {
      // Unknown mode: the same fallback as the WGSL pass (posMagLev).
      const pos = integrateMagLev({ phase }, idx, u.time);
      px = pos[0]; py = pos[1]; pz = pos[2];
    }

    particles[base] = px;
    particles[base + 1] = py;
    particles[base + 2] = pz;
    particles[base + 4] = vx;
    particles[base + 5] = vy;
    particles[base + 6] = vz;
    particles[base + 7] = aux;
  }
}

/** Seed particle buffer for a device type. */
export function seedParticles(
  particles: Float32Array,
  deviceId: DeviceSeedId,
  count: number
): void {
  for (let i = 0; i < count; i++) {
    const base = i * 8;
    particles[base + 3] = simRandom();
    if (deviceId === 'seg') {
      const theta = simRandom() * Math.PI * 2;
      const r = 2 + simRandom() * 4;
      particles[base] = r * Math.cos(theta);
      particles[base + 1] = (simRandom() - 0.5) * 6;
      particles[base + 2] = r * Math.sin(theta);
    } else if (deviceId === 'maglev') {
      const r = 0.8 + simRandom() * 2.2;
      const a = simRandom() * Math.PI * 2;
      particles[base] = Math.cos(a) * r;
      particles[base + 1] = 0.6 + simRandom() * 0.8;
      particles[base + 2] = Math.sin(a) * r;
    } else if (deviceId === 'homopolar') {
      const r = 0.2 + simRandom() * 0.9;
      const a = simRandom() * Math.PI * 2;
      particles[base] = Math.cos(a) * r;
      particles[base + 1] = 0.14 + simRandom() * 0.06;
      particles[base + 2] = Math.sin(a) * r;
    } else if (deviceId === 'halbach-viz') {
      const r = 0.6 + simRandom() * 2.0;
      const a = simRandom() * Math.PI * 2;
      particles[base] = Math.cos(a) * r;
      particles[base + 1] = 0.2 + simRandom() * 0.6;
      particles[base + 2] = Math.sin(a) * r;
    } else if (deviceId === 'pulse-coil') {
      const r = 0.3 + simRandom() * 1.2;
      const a = simRandom() * Math.PI * 2;
      particles[base] = Math.cos(a) * r;
      particles[base + 1] = 0.15 + simRandom() * 0.7;
      particles[base + 2] = Math.sin(a) * r;
    } else if (deviceId === 'solar' || deviceId === 'peltier') {
      const ledCount = 6;
      const ledIdx = Math.floor(simRandom() * ledCount);
      const ledAngle = (ledIdx / ledCount) * Math.PI * 2;
      const ledRadius = 3.0;
      particles[base] = Math.cos(ledAngle) * ledRadius;
      particles[base + 1] = 3.0 + simRandom() * 0.5;
      particles[base + 2] = Math.sin(ledAngle) * ledRadius;
    } else {
      particles[base + 1] = (simRandom() - 0.5) * 6;
    }
    particles[base + 4] = 0;
    particles[base + 5] = 0;
    particles[base + 6] = 0;
    particles[base + 7] = 0;
  }
}

/** Default solar refractive index from ValidatedConstants */
export const DEFAULT_SOLAR_N2 = ValidatedConstants.SILICON_REFRACTIVE_INDEX;
