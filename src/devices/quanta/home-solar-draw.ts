/**
 * Home solar + battery — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant and the particle uniforms are home-solar.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import { MATERIAL_COPPER, MATERIAL_LAB_BASE, MATERIAL_STRUCTURAL } from '../material-roles';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import type { DeviceDrawModule } from '../types';
import { HOME_SOLAR, DEG, clamp01, homeSolarParticleUniforms } from './home-solar';

// ---- Scene ---------------------------------------------------------------

/** Device-local render units. Mirrored in posHomeSolar (WGSL) / homeSolarPacketPosition (TS). */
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

export function homeSolarMeshFromState(s: Partial<DevicePhysicsState> | null | undefined, time = 0): { cylinders: () => InstanceArray } {
  const [pvN, batteryN, loadN, gridN] = homeSolarParticleUniforms(s ?? {});
  return buildHomeSolarMesh({ pvN, batteryN, loadN, gridN, soc: s?.homeSolarSoc ?? 0.5, hour: s?.homeSolarHour ?? 9, time });
}

/** CPU sparks along the pipes (fallback for the GPU particle mode). */
export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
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

export const mesh: DeviceDrawModule['mesh'] = (s, { time }) => homeSolarMeshFromState(s, time);

/** An idle pipe parks its packets at the inverter, as posHomeSolar does. */
export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => homeSolarPacketPosition(idx, phase, t, p) ?? HOME_SOLAR_SCENE.inverter;
