/**
 * Lenz drop tube — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant and the particle uniforms are drop-tube.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import {
  MATERIAL_COPPER,
  MATERIAL_LAB_BASE,
  MATERIAL_QUANTA_MAGNET,
  MATERIAL_STRUCTURAL
} from '../material-roles';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import type { DeviceDrawModule } from '../types';
import { TUBE, STAGE_HELD, dropTubeReleaseDepthM, CATCH_DEPTH_M, dropTubeTravelNorm } from './drop-tube';

/**
 * Scene layout, in device-local render units — deliberately separate from the
 * SI numbers in `TUBE`. Travel along the tube is drawn at `unitsPerM`; the
 * bore and the magnet are drawn far larger than that (the shared instance
 * cylinder is r = 0.8, h = 2.5 and carries no per-instance scale), so near the
 * magnet distances are in bore radii, as in any textbook figure. The tube is a
 * stack of rings — the same rings the drag law is derived from — which also
 * leaves gaps to see the magnet through. Particle paths (`posDropTube` in
 * particle-compute.wgsl and `integrateDropTube` below)
 * mirror these numbers.
 */
export const DROP_SCENE = Object.freeze({
  unitsPerM: 16,
  tubeTopY: 4.8,      // tube mouth (depth 0); the bottom is tubeLengthM below
  hoopCount: 4,       // rings making the tube
  hoopRadiusU: 2.6,   // ring radius (tube radius is the shared 0.8)
  hoopSegments: 8,    // tangential cylinders per ring
  magnetHalfU: 1.25,  // half the shared cylinder height
  loopOffsetU: 1.8,   // eddy loops sit just beyond the magnet's faces
  clampGapU: 0.9      // how far the clamp jaws part once they let go
});

/** Scene Y of the magnet centre for a plant depth (m). */
export function dropTubeSceneY(depthM: number): number {
  return DROP_SCENE.tubeTopY - depthM * DROP_SCENE.unitsPerM;
}

/** Scene Y of the drawn tube's bottom edge. */
const TUBE_BOTTOM_Y = dropTubeSceneY(TUBE.tubeLengthM);

/** Scene Y travel range — the highest clamp to the catch pad. */
export const DROP_Y_TOP = dropTubeSceneY(-TUBE.releaseMaxM);

export const DROP_Y_BOTTOM = dropTubeSceneY(CATCH_DEPTH_M);

const SIN45 = Math.SQRT1_2;

/** +Y → ±X: quarter turn about Z (horizontal clamp jaw). */
const ALONG_X: number[] = [0, 0, SIN45, SIN45];

/** Cylinder laid tangentially at `theta` in the XZ plane (see jumping-ring.ts). */
function tangentQuat(theta: number): number[] {
  const half = (Math.PI * 0.5 - theta) * 0.5;
  const sy = Math.sin(half);
  const cy = Math.cos(half);
  return [sy * SIN45, sy * SIN45, cy * SIN45, cy * SIN45];
}

const COPPER = [0.86, 0.52, 0.28];

const NON_CONDUCTOR = [0.78, 0.82, 0.86];

/**
 * Magnet + catch pad + release clamp + the ring-stack tube.
 *
 * Instance order is the overview LOD prefix (`meshLodInstanceCount` draws the
 * first N): the magnet and the pad survive `proxy`, and the rings are emitted
 * even segments first, so `simplified` keeps every ring at half its segments
 * rather than dropping the bottom of the tube.
 *
 * @param travelNorm  dropTubeTravelNorm(depth), 0..1
 * @param aheadNorm   loop current ahead of the magnet / iEddyMaxA, 0..1
 * @param behindNorm  loop current behind it / iEddyMaxA, 0..1
 * @param sigmaNorm   σ / sigmaMaxMSm, 0..1 (wall tint: copper → plastic grey)
 * @param clampNorm   dropTubeTravelNorm(clamp depth), 0..1
 * @param held        clamp jaws closed on the magnet
 */
export function buildDropTubeMesh(
  travelNorm = dropTubeTravelNorm(dropTubeReleaseDepthM(0)),
  aheadNorm = 0,
  behindNorm = 0,
  sigmaNorm = TUBE.tubeSigmaMSm / TUBE.sigmaMaxMSm,
  clampNorm = travelNorm,
  held = true
): { cylinders: () => InstanceArray } {
  const { tubeTopY, hoopCount, hoopRadiusU, hoopSegments, magnetHalfU, loopOffsetU, clampGapU } = DROP_SCENE;
  const yAt = (n: number): number => DROP_Y_TOP + Math.max(0, Math.min(1, n)) * (DROP_Y_BOTTOM - DROP_Y_TOP);
  const yMag = yAt(travelNorm);
  const yClamp = yAt(clampNorm);
  const ahead = Math.max(0, Math.min(1, aheadNorm));
  const behind = Math.max(0, Math.min(1, behindNorm));
  const s = Math.max(0, Math.min(1, sigmaNorm));
  const wall = COPPER.map((c, i) => NON_CONDUCTOR[i] + (c - NON_CONDUCTOR[i]) * Math.sqrt(s));
  const padTop = DROP_Y_BOTTOM - magnetHalfU;

  // Ring centres: the stack spans the drawn tube exactly (each ring is 1.6 thick).
  const hoopY: number[] = [];
  const pitch = (tubeTopY - TUBE_BOTTOM_Y - 1.6) / Math.max(1, hoopCount - 1);
  for (let i = 0; i < hoopCount; i++) hoopY.push(tubeTopY - 0.8 - i * pitch);

  return {
    cylinders: (): InstanceArray => {
      const out: InstanceArray = [];
      // The magnet — the only thing on the bench that moves.
      out.push(packInstance([0, yMag, 0], MATERIAL_QUANTA_MAGNET, [0, 0, 0, 1], [0.72, 0.74, 0.8], 0.05));
      // Catch pad / pedestal under the tube.
      out.push(packInstance([0, padTop - 1.25, 0], MATERIAL_LAB_BASE, [0, 0, 0, 1], [0.2, 0.21, 0.24], 0.02));
      // Release clamp: a bar across the magnet's top face at the clamp height,
      // which parts into two jaws once it lets go.
      const jawY = yClamp + magnetHalfU + 0.5;
      const jawX = 1.25 + (held ? 0 : clampGapU);
      out.push(packInstance([-jawX, jawY, 0], MATERIAL_STRUCTURAL, ALONG_X, [0.5, 0.52, 0.56], 0.02));
      out.push(packInstance([jawX, jawY, 0], MATERIAL_STRUCTURAL, ALONG_X, [0.5, 0.52, 0.56], 0.02));
      // The tube as a stack of shorted rings. A ring glows with the eddy loop
      // nearest it, widened to the ring pitch so it reads (illustrative: the
      // real loops sit within a bore radius or two of the magnet).
      const glowFor = (y: number): number => {
        const kAhead = Math.exp(-(((y - (yMag - loopOffsetU)) / 2.2) ** 2));
        const kBehind = Math.exp(-(((y - (yMag + loopOffsetU)) / 2.2) ** 2));
        return 0.04 + 0.75 * Math.max(ahead * kAhead, behind * kBehind);
      };
      for (let pass = 0; pass < 2; pass++) {
        for (let r = 0; r < hoopCount; r++) {
          const glow = glowFor(hoopY[r]);
          for (let i = pass; i < hoopSegments; i += 2) {
            const a = (i / hoopSegments) * Math.PI * 2;
            out.push(packInstance(
              [Math.cos(a) * hoopRadiusU, hoopY[r], Math.sin(a) * hoopRadiusU],
              MATERIAL_COPPER,
              tangentQuat(a),
              wall,
              glow
            ));
          }
        }
      }
      return out;
    }
  };
}

/** Mesh for a plant state — shared by the WebGPU hot-update and the WebGL2 draw. */
export function dropTubeMeshFromState(s: Partial<DevicePhysicsState> | null | undefined): { cylinders: () => InstanceArray } {
  const depth = s?.dropTubeDepthM ?? dropTubeReleaseDepthM(0);
  return buildDropTubeMesh(
    dropTubeTravelNorm(depth),
    Math.min(1, (s?.dropTubeEddyIA ?? 0) / TUBE.iEddyMaxA),
    Math.min(1, (s?.dropTubeEddyTrailIA ?? 0) / TUBE.iEddyMaxA),
    (s?.dropTubeSigmaMSm ?? TUBE.tubeSigmaMSm) / TUBE.sigmaMaxMSm,
    dropTubeTravelNorm(s?.dropTubeClampDepthM ?? depth),
    (s?.dropTubeStage ?? STAGE_HELD) === STAGE_HELD
  );
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const s = instance.physicsState;
  const vN = Math.min(1, Math.abs(s?.dropTubeVMps ?? 0) / TUBE.vRefMps);
  const count = Math.floor(budget * 0.4 * Math.max(gate(energy, 0.02, 0.5), vN));
  const yMag = dropTubeSceneY(s?.dropTubeDepthM ?? dropTubeReleaseDepthM(0));
  const { hoopRadiusU, loopOffsetU, magnetHalfU } = DROP_SCENE;
  const aheadN = Math.min(1, (s?.dropTubeEddyIA ?? 0) / TUBE.iEddyMaxA);
  const behindN = Math.min(1, (s?.dropTubeEddyTrailIA ?? 0) / TUBE.iEddyMaxA);
  // Sparks riding the two eddy loops, plus a short wake above the magnet.
  // Illustrative — the particles are kinematic, the plant above is the physics.
  for (let k = 0; k < count; k++) {
    const u = (k / Math.max(1, count) + time * 0.7) % 1;
    if (k % 3 === 2) {
      pushParticle(
        Math.sin(k * 2.39) * 0.35,
        yMag + magnetHalfU + u * (0.6 + vN * 6),
        Math.cos(k * 2.39) * 0.35,
        2.0 + Math.random()
      );
      continue;
    }
    const isAhead = k % 3 === 0;
    const strength = isAhead ? aheadN : behindN;
    if (strength < 0.02) continue;
    const dir = isAhead ? 1 : -1;
    const a = u * Math.PI * 2 * dir + time * (1 + strength * 5) * dir;
    pushParticle(
      Math.cos(a) * hoopRadiusU,
      yMag + (isAhead ? -loopOffsetU : loopOffsetU),
      Math.sin(a) * hoopRadiusU,
      2.5 + Math.random()
    );
  }
  return true;
};

const fract = (x: number): number => ((x % 1) + 1) % 1;

/** Mirrors posDropTube in particle-compute.wgsl. */
export function integrateDropTube(
  p: { phase: number },
  idx: number,
  t: number,
  travelN = 0,
  vN = 0,
  aheadN = 0,
  behindN = 0
): [number, number, number] {
  const phase = p.phase;
  // 9.6 / -6.08 / 2.6 / 1.25 / 1.8 mirror DROP_Y_TOP / DROP_Y_BOTTOM /
  // hoopRadiusU / magnetHalfU / loopOffsetU in devices/quanta/drop-tube.ts
  // (device-local render units, not metres).
  const yMag = 9.6 + (-6.08 - 9.6) * Math.max(0, Math.min(1, travelN));
  const hoopR = 2.6;
  const magHalf = 1.25;
  const loopOff = 1.8;
  const kind = idx % 8;

  if (kind < 4) {
    const ahead = kind < 2;
    const s = ahead ? aheadN : behindN;
    if (s < 0.02) {
      const a0 = phase * 6.28318;
      return [Math.cos(a0) * 0.3, yMag + (fract(phase * 7.0) - 0.5) * 1.6, Math.sin(a0) * 0.3];
    }
    const dir = ahead ? 1 : -1;
    const a = (phase * 6.28318 + t * (1.0 + s * 5.0)) * dir;
    const r = hoopR + (fract(idx * 0.37) - 0.5) * 0.5;
    const y = yMag + (ahead ? -loopOff : loopOff) + (fract(idx * 0.73) - 0.5) * 0.6 * s;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  }

  if (kind < 7) {
    const u = fract(phase + t * (0.6 + 2.0 * vN));
    const a = phase * 43.98;
    const r = 0.25 + 0.35 * u;
    return [Math.cos(a) * r, yMag + magHalf + u * (0.6 + vN * 7.0), Math.sin(a) * r];
  }

  const th = fract(phase + t * 0.15) * 3.14159;
  const ph = fract(idx * 0.618) * 6.28318;
  const st = Math.sin(th);
  const rr = 3.4 * st * st;
  return [rr * st * Math.cos(ph), yMag + rr * Math.cos(th), rr * st * Math.sin(ph)];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => dropTubeMeshFromState(s);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateDropTube({ phase }, idx, t, ...p);
