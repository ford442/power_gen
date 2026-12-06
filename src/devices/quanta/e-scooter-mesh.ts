/**
 * E-scooter mesh — the lazy half of the drawing (fetched on the bench's first
 * draw by e-scooter.ts; the WebGL2 renderer imports it directly).
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import { MATERIAL_COPPER, MATERIAL_LAB_BASE, MATERIAL_STRUCTURAL } from '../material-roles';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { SCOOTER } from './e-scooter-plant';
import { SCOOTER_GENERATORS } from './e-scooter-generators';
import { SCOOTER_PIPES, SCOOTER_SCENE, scooterParticleUniforms } from './e-scooter-paths';

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const clamp01 = (x: number): number => clamp(x, 0, 1);
const SIN45 = Math.SQRT1_2;

/** Quaternion taking +Y to the unit direction (dx, dy, dz). */
function yTo(dx: number, dy: number, dz: number): number[] {
  const len = Math.hypot(dx, dy, dz) || 1;
  const x = dx / len, y = dy / len, z = dz / len;
  if (y > 0.9999) return [0, 0, 0, 1];
  if (y < -0.9999) return [1, 0, 0, 0];
  const ax = z, az = -x;
  const al = Math.hypot(ax, az) || 1;
  const s = Math.sin(Math.acos(clamp(y, -1, 1)) / 2);
  return [(ax / al) * s, 0, (az / al) * s, Math.cos(Math.acos(clamp(y, -1, 1)) / 2)];
}

const ALONG_X = yTo(1, 0, 0);
const ALONG_Z: number[] = [SIN45, 0, 0, SIN45];

export interface ScooterMeshInput {
  soc: number;
  scrollUnits: number;
  gradePct: number;
  batteryTempC: number;
  motorTempC: number;
  discTempC: number;
  /** Hub flow −1..1 (+ motoring). */
  motorN: number;
  batteryN: number;
  solarN: number;
  auxN: number;
  generator: number;
  iceOn: boolean;
  time: number;
}

/** 25 °C → 0, 25 + span → 1. */
const heatN = (tC: number, span: number): number => clamp01((tC - SCOOTER.ambientC) / span);

function mix(a: readonly number[], b: readonly number[], k: number): number[] {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function socColor(soc: number): number[] {
  if (soc > 0.5) return [0.25 + (1 - soc) * 1.2, 0.85, 0.35];
  return [0.95, 0.3 + soc * 1.1, 0.2];
}

function pushPipe(out: InstanceArray, a: readonly number[], b: readonly number[], flowN: number, color: number[], segments: number): void {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const rot = yTo(dx, dy, dz);
  const glow = 0.03 + 0.6 * clamp01(Math.abs(flowN));
  for (let i = 0; i < segments; i++) {
    const u = (i + 0.5) / segments;
    out.push(packInstance([a[0] + dx * u, a[1] + dy * u, a[2] + dz * u - 1.0], MATERIAL_COPPER, rot, color, glow));
  }
}

function pushWheel(out: InstanceArray, hub: readonly number[], r: number, n: number, angle: number, color: number[]): void {
  for (let k = 0; k < n; k++) {
    const th = angle + (2 * Math.PI * k) / n;
    const c = k === 0 ? [0.85, 0.85, 0.3] : color;
    out.push(packInstance([hub[0] + r * Math.cos(th), hub[1] + r * Math.sin(th), hub[2]], MATERIAL_STRUCTURAL, yTo(-Math.sin(th), Math.cos(th), 0), c, k === 0 ? 0.2 : 0.02));
  }
}

const HOT = [1.0, 0.35, 0.1];

/**
 * Instance order is the overview LOD prefix: pad, wheels, deck, battery,
 * controller, hub, stem; then solar cells, brake disc, road, generator, pipes.
 */
export function buildScooterMesh(m: ScooterMeshInput): { cylinders: () => InstanceArray } {
  const S = SCOOTER_SCENE;
  return {
    cylinders: (): InstanceArray => {
      const out: InstanceArray = [];
      const grey = [0.55, 0.57, 0.6];
      out.push(packInstance([0, -0.6, 0], MATERIAL_LAB_BASE, [0, 0, 0, 1], [0.2, 0.22, 0.24], 0.02));
      // Wheels roll: the rim turns clockwise (seen from the camera) as the scooter moves +x.
      const spin = -m.scrollUnits / S.wheelR;
      pushWheel(out, S.rearHub, S.wheelR, S.wheelSegments, spin, [0.12, 0.12, 0.13]);
      pushWheel(out, S.frontHub, S.wheelR, S.wheelSegments, spin, [0.12, 0.12, 0.13]);
      // Deck, with a rear fender arm to the rear hub.
      for (let i = 0; i < 9; i++) {
        out.push(packInstance([-10 + i * 2.5, S.deckY, 0], MATERIAL_STRUCTURAL, ALONG_X, [0.3, 0.32, 0.36], 0.02));
      }
      out.push(packInstance([-13.2, 5.6, 0], MATERIAL_STRUCTURAL, yTo(-1, -0.25, 0), [0.3, 0.32, 0.36], 0.02));
      // Battery: cells lit to SoC; their tint runs to orange as the pack warms (+10 K full scale — a real pack warms slowly).
      const lit = m.soc * S.batteryCells;
      const packHot = heatN(m.batteryTempC, 10);
      const col = mix(socColor(m.soc), HOT, packHot * 0.7);
      const pulse = 0.5 + 0.5 * Math.sin(m.time * (m.batteryN >= 0 ? 6 : -6));
      for (let i = 0; i < S.batteryCells; i++) {
        const fill = clamp01(lit - i);
        const top = i === Math.min(S.batteryCells - 1, Math.floor(lit));
        const glow = fill > 0 ? 0.12 + 0.3 * fill + (top ? clamp01(Math.abs(m.batteryN)) * 0.45 * pulse : 0) + packHot * 0.2 : 0.02;
        const bx = S.battery[0] + (i - (S.batteryCells - 1) / 2) * S.batteryPitch;
        out.push(packInstance([bx, S.battery[1], S.battery[2]], MATERIAL_STRUCTURAL, [0, 0, 0, 1], fill > 0 ? col : [0.22, 0.24, 0.27], glow));
      }
      // Controller: green regen, amber motoring.
      const ctrlCol = m.motorN < 0 ? [0.3, 0.95, 0.5] : [1.0, 0.75, 0.3];
      out.push(packInstance([...S.controller], MATERIAL_STRUCTURAL, ALONG_X, ctrlCol, 0.05 + 0.5 * clamp01(Math.abs(m.motorN))));
      // Hub motor: amber motoring / green regen, warming toward red with winding temperature.
      const motorHot = heatN(m.motorTempC, 40);
      const hubCol = mix(m.motorN < 0 ? [0.3, 0.95, 0.5] : [1.0, 0.7, 0.25], HOT, motorHot * 0.6);
      out.push(packInstance([...S.rearHub], MATERIAL_COPPER, ALONG_Z, hubCol, 0.06 + 0.6 * clamp01(Math.abs(m.motorN)) + motorHot * 0.2));
      out.push(packInstance([...S.frontHub], MATERIAL_STRUCTURAL, ALONG_Z, [0.5, 0.52, 0.55], 0.02));
      // Stem (front hub → bar) and handlebar.
      const st = [S.handlebar[0] - S.frontHub[0], S.handlebar[1] - S.frontHub[1]];
      const stRot = yTo(st[0], st[1], 0);
      const stemSegs = 9;
      for (let i = 0; i < stemSegs; i++) {
        const u = (i + 0.5) / stemSegs;
        out.push(packInstance([S.frontHub[0] + st[0] * u, S.frontHub[1] + st[1] * u, 0], MATERIAL_STRUCTURAL, stRot, grey, 0.02));
      }
      for (const z of [-2.5, 0, 2.5]) out.push(packInstance([S.handlebar[0], S.handlebar[1], z], MATERIAL_STRUCTURAL, ALONG_Z, [0.2, 0.2, 0.22], 0.02));
      // Deck solar: cells across the deck top, brightening with output.
      for (let i = 0; i < 7; i++) {
        out.push(packInstance([-7.2 + i * 2.4, S.deckY + 1.2, 0], MATERIAL_STRUCTURAL, ALONG_Z, [0.08, 0.16 + 0.15 * m.solarN, 0.42 + 0.3 * m.solarN], 0.04 + 0.5 * m.solarN));
      }
      // Front brake disc: dark at ambient, red-hot at +150 K.
      const discHot = heatN(m.discTempC, 150);
      for (let k = 0; k < 8; k++) {
        const th = (2 * Math.PI * k) / 8 + spin;
        out.push(packInstance([S.frontHub[0] + 2.2 * Math.cos(th), S.frontHub[1] + 2.2 * Math.sin(th), 1.4], MATERIAL_STRUCTURAL, yTo(-Math.sin(th), Math.cos(th), 0), mix([0.35, 0.36, 0.4], [1.0, 0.25, 0.05], discHot), 0.02 + 0.9 * discHot));
      }
      // Road dashes scroll under the scooter; tinted amber uphill, blue downhill.
      const roadCol = m.gradePct > 0.5 ? [0.95, 0.7, 0.25] : m.gradePct < -0.5 ? [0.3, 0.6, 1.0] : [0.75, 0.75, 0.7];
      const L = 64;
      for (let k = 0; k < 8; k++) {
        const x = ((((k * 8 - m.scrollUnits) % L) + L) % L) - L / 2;
        out.push(packInstance([x, -0.9, 5], MATERIAL_STRUCTURAL, ALONG_X, roadCol, 0.08));
      }
      pushGenerator(out, m, spin);
      // Energy pipes along the low bus: deck blue, DC amber, regen / charging green.
      const dc = [1.0, 0.7, 0.25];
      const P = SCOOTER_PIPES;
      pushPipe(out, P.solar, P.controller, m.solarN, [0.4, 0.7, 1.0], 4);
      pushPipe(out, P.controller, P.battery, m.batteryN, m.batteryN > 0 ? [0.3, 0.95, 0.5] : dc, 4);
      pushPipe(out, P.controller, P.motor, m.motorN, m.motorN < 0 ? [0.3, 0.95, 0.5] : dc, 9);
      if (m.generator > 0) pushPipe(out, P.aux[m.generator], P.controller, m.auxN, [0.85, 0.5, 1.0], 5);
      return out;
    }
  };
}

/** The extra generator's hardware, by SCOOTER_GENERATORS index. */
function pushGenerator(out: InstanceArray, m: ScooterMeshInput, spin: number): void {
  const S = SCOOTER_SCENE;
  const c = S.generator[m.generator] ?? S.controller;
  const glow = 0.04 + 0.6 * m.auxN;
  const grey = [0.55, 0.57, 0.6];
  switch (SCOOTER_GENERATORS[m.generator]?.key) {
    case 'canopy':
      out.push(packInstance([S.handlebar[0], S.handlebar[1] + 2.5, 0], MATERIAL_STRUCTURAL, [0, 0, 0, 1], grey, 0.02));
      for (let i = 0; i < 6; i++) {
        out.push(packInstance([c[0] - 6.25 + i * 2.5, c[1], 0], MATERIAL_STRUCTURAL, ALONG_Z, [0.08, 0.16 + 0.15 * m.auxN, 0.42 + 0.3 * m.auxN], glow));
      }
      break;
    case 'wind': {
      out.push(packInstance([...c], MATERIAL_STRUCTURAL, ALONG_X, grey, 0.05));
      const rotor = spin * 1.5;
      for (let k = 0; k < 3; k++) {
        const th = rotor + (2 * Math.PI * k) / 3;
        // Blades in the plane facing the oncoming air (y–z), ahead of the nacelle.
        out.push(packInstance([c[0] + 1.4, c[1] + 2 * Math.cos(th), 2 * Math.sin(th)], MATERIAL_STRUCTURAL, yTo(0, Math.cos(th), Math.sin(th)), [0.9, 0.9, 0.92], glow));
      }
      break;
    }
    case 'regen-wheel': {
      const arm = [c[0] - S.rearHub[0], c[1] - S.rearHub[1]];
      for (const u of [0.3, 0.7]) {
        out.push(packInstance([S.rearHub[0] + arm[0] * u, S.rearHub[1] + arm[1] * u, -1.8], MATERIAL_STRUCTURAL, yTo(arm[0], arm[1], 0), grey, 0.02));
      }
      pushWheel(out, c, 2, 6, spin * (S.wheelR / 2), m.auxN > 0 ? [0.3, 0.95, 0.5] : [0.15, 0.15, 0.16]);
      out.push(packInstance([...c], MATERIAL_COPPER, ALONG_Z, [0.3, 0.95, 0.5], glow));
      break;
    }
    case 'pedal': {
      out.push(packInstance([...c], MATERIAL_COPPER, ALONG_Z, [0.85, 0.5, 1.0], glow));
      const crank = m.auxN > 0 ? m.time * 7.5 : 0;
      for (const side of [0, Math.PI]) {
        const th = crank + side;
        out.push(packInstance([c[0] + 1.6 * Math.cos(th), c[1] + 1.6 * Math.sin(th), side === 0 ? 1.8 : -1.8], MATERIAL_STRUCTURAL, yTo(Math.cos(th), Math.sin(th), 0), grey, 0.03));
      }
      break;
    }
    case 'range-extender': {
      const hot = m.iceOn ? 0.5 + 0.15 * Math.sin(m.time * 40) : 0;
      const body = m.iceOn ? [1.0, 0.55, 0.2] : [0.4, 0.38, 0.36];
      out.push(packInstance([c[0] - 1.2, c[1], 0], MATERIAL_STRUCTURAL, ALONG_Z, body, 0.03 + hot));
      out.push(packInstance([c[0] + 1.2, c[1], 0], MATERIAL_STRUCTURAL, ALONG_Z, body, 0.03 + hot));
      out.push(packInstance([c[0] - 3.4, c[1] + 0.6, 1.4], MATERIAL_STRUCTURAL, ALONG_X, [0.3, 0.3, 0.3], 0.02 + hot * 0.4));
      break;
    }
    default:
      break;
  }
}

export function scooterMeshFromState(s: Partial<DevicePhysicsState> | null | undefined, time = 0): { cylinders: () => InstanceArray } {
  const st = s ?? {};
  const [solarN, auxPacked, batteryN, motorN] = scooterParticleUniforms(st);
  const generator = Math.floor(auxPacked);
  return buildScooterMesh({
    soc: st.scooterSoc ?? 0.6,
    scrollUnits: (st.scooterDistanceM ?? 0) * SCOOTER_SCENE.unitsPerMetre,
    gradePct: st.scooterGradePct ?? 0,
    batteryTempC: st.scooterBatteryTempC ?? SCOOTER.ambientC,
    motorTempC: st.scooterMotorTempC ?? SCOOTER.ambientC,
    discTempC: st.scooterDiscTempC ?? SCOOTER.ambientC,
    motorN,
    batteryN,
    solarN,
    auxN: auxPacked - generator,
    generator,
    iceOn: st.scooterIceOn === true,
    time
  });
}
