/**
 * Thomson jumping ring — drawing (lazy chunk, see devices/device-draw.ts).
 * The plant is jumping-ring.ts.
 */

import { packInstance, type InstanceArray } from '../../device-mesh-layouts';
import {
  MATERIAL_STEEL_BASE,
  MATERIAL_STRUCTURAL,
  MATERIAL_COPPER,
  MATERIAL_QUANTA_COIL,
  MATERIAL_QUANTA_FLOATER
} from '../material-roles';
import type { DeviceDrawModule } from '../types';
import { RING, TWO_PI } from './jumping-ring';

/**
 * Scene layout, in device-local render units — deliberately separate from the
 * SI numbers in `RING`. The shared instance cylinder is r = 0.8, h = 2.5
 * (mesh-renderer `deviceCylinder`) and carries no per-instance scale, so the
 * pole is drawn as a stack of segments and the ring as a chain of tangential
 * ones, at a size that reads next to the other benches rather than at
 * 1 unit = 1 m. Particle paths (`posJumpingRing` in particle-compute.wgsl and
 * `integrateJumpingRing` below) use the same numbers
 * so the flux packets track the pole they are drawn on.
 */
export const RING_SCENE = Object.freeze({
  baseY: -1.0,        // core shoulder — ringHeightM 0 sits here, clear of the winding
  poleU: 12.5,        // pole run above the shoulder (maps to poleHeightM)
  poleBottomY: -7.0,  // core foot, below the winding
  poleSegments: 8,    // stacked instance cylinders making the core
  ringRadiusU: 2.8,   // aluminium ring radius (tube radius is the shared 0.8)
  ringSegments: 8,    // tangential cylinders making the ring
  windingSegments: 8, // cylinders per winding course
  windingRadiusU: 1.7 // primary winding bundle radius around the core
});

const SIN45 = Math.SQRT1_2;

/** +Y → ±X: quarter turn about Z. Yawing this about Y lays a ring segment. */
const ALONG_X: number[] = [0, 0, SIN45, SIN45];

/**
 * Quaternion for a cylinder laid *tangentially* at angle `theta` in the XZ
 * plane — the segments have to run along the ring, not stick out of it like
 * spokes. ALONG_X puts the axis on ±X; a yaw of `π/2 − theta` about Y then
 * carries ±X onto the tangent (−sin θ, 0, cos θ). The expansion below is
 * q_yaw(π/2 − theta) ⊗ ALONG_X.
 */
function tangentQuat(theta: number): number[] {
  const half = (Math.PI * 0.5 - theta) * 0.5;
  const sy = Math.sin(half);
  const cy = Math.cos(half);
  return [sy * SIN45, sy * SIN45, cy * SIN45, cy * SIN45];
}

/**
 * Base + laminated core pole + primary winding + the aluminium ring at its
 * current height.
 *
 * @param heightNorm  ringHeightM / poleHeightM, 0..1
 * @param ringNorm  |I_ring| / iRingMaxA, 0..1 (ring glow — this is the current
 *                  doing the lifting, so it is the thing to look at)
 * @param primaryNorm  |I_p| / iPrimaryMaxA, 0..1 (winding glow)
 * @param kNorm  k(h) / k0, 0..1 (core glow — the coupling falling with height)
 */
export function buildJumpingRingMesh(
  heightNorm = 0,
  ringNorm = 0,
  primaryNorm = 0,
  kNorm = 1
): { cylinders: () => InstanceArray } {
  const {
    baseY, poleU, poleBottomY, poleSegments, ringRadiusU, ringSegments,
    windingSegments, windingRadiusU
  } = RING_SCENE;
  const h = Math.max(0, Math.min(1, heightNorm));
  const yRing = baseY + h * poleU;
  const coreGlow = 0.04 + Math.max(0, Math.min(1, kNorm)) * 0.3;
  const windingGlow = 0.05 + Math.max(0, Math.min(1, primaryNorm)) * 0.55;
  const ringGlow = 0.06 + Math.max(0, Math.min(1, ringNorm)) * 0.7;
  const aluminium = [0.78, 0.8, 0.84];

  return {
    cylinders: (): InstanceArray => {
      const out: InstanceArray = [];
      // Bench plinth
      out.push(packInstance([0, poleBottomY - 1.6, 0], MATERIAL_STEEL_BASE, [0, 0, 0, 1], [0.4, 0.42, 0.46], 0.02));
      // Laminated core pole — one stack from the foot up past the top of travel
      const poleTop = baseY + poleU;
      for (let i = 0; i < poleSegments; i++) {
        const y = poleBottomY + (i + 0.5) * ((poleTop - poleBottomY) / poleSegments);
        out.push(packInstance([0, y, 0], MATERIAL_STRUCTURAL, [0, 0, 0, 1], [0.46, 0.48, 0.52], coreGlow));
      }
      // Primary winding bundle around the base of the core — two stacked
      // courses so it reads as a wound former rather than a single collar.
      for (let course = 0; course < 2; course++) {
        for (let i = 0; i < windingSegments; i++) {
          const a = ((i + course * 0.5) / windingSegments) * TWO_PI;
          out.push(packInstance(
            [Math.cos(a) * windingRadiusU, poleBottomY + 1.4 + course * 2.4, Math.sin(a) * windingRadiusU],
            MATERIAL_QUANTA_COIL,
            [0, 0, 0, 1],
            [0.85, 0.5, 0.2],
            windingGlow
          ));
        }
      }
      // Supply leads at the foot
      out.push(packInstance([-windingRadiusU - 2.0, poleBottomY + 0.2, 0], MATERIAL_COPPER, ALONG_X, [0.9, 0.7, 0.3], windingGlow));
      out.push(packInstance([windingRadiusU + 2.0, poleBottomY + 0.2, 0], MATERIAL_COPPER, ALONG_X, [0.3, 0.7, 0.9], windingGlow));
      // The aluminium ring — a chain of tangential segments whose Y is the
      // plant's ringHeightM. This is the only thing on the bench that moves.
      for (let i = 0; i < ringSegments; i++) {
        const a = (i / ringSegments) * TWO_PI;
        out.push(packInstance(
          [Math.cos(a) * ringRadiusU, yRing, Math.sin(a) * ringRadiusU],
          MATERIAL_QUANTA_FLOATER,
          tangentQuat(a),
          aluminium,
          ringGlow
        ));
      }
      return out;
    }
  };
}

export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, energy, gate, pushParticle, time } = ctx;
  const flowGate = Math.pow(gate(energy, 0.03, 0.55), 1.1);
  const count = Math.floor(budget * 0.6 * flowGate);
  const s = instance.physicsState;
  const { baseY, poleU, ringRadiusU } = RING_SCENE;
  const hNorm = Math.min(1, (s?.ringHeightM ?? 0) / RING.poleHeightM);
  const irNorm = Math.min(1, Math.abs(s?.ringCurrentA ?? 0) / RING.iRingMaxA);
  const kNorm = Math.min(1, (s?.ringCouplingK ?? RING.couplingK0) / RING.couplingK0);
  const yRing = baseY + hNorm * poleU;
  // Flux packets running up the core and back down outside it, plus a ring of
  // current packets riding the aluminium. Illustrative — the particles are
  // kinematic, the ODE above is the physics (ADR-0002).
  for (let k = 0; k < count; k++) {
    const u = ((k / Math.max(1, count)) + time * (0.3 + irNorm * 0.9)) % 1;
    if (k % 5 === 0) {
      // Ring current: packets orbiting the aluminium at its live height.
      const a = u * TWO_PI + time * (1.0 + irNorm * 4.0);
      pushParticle(
        Math.cos(a) * ringRadiusU,
        yRing + Math.sin(time * 9 + k) * 0.12 * irNorm,
        Math.sin(a) * ringRadiusU,
        2.5 + Math.random()
      );
      continue;
    }
    const a = (k * 0.618) % 1 * TWO_PI;
    let y: number;
    let radius: number;
    if (u < 0.45) {
      y = baseY + (u / 0.45) * poleU;
      radius = 0.55;
    } else if (u < 0.55) {
      const t01 = (u - 0.45) / 0.1;
      y = baseY + poleU;
      radius = 0.55 + t01 * (ringRadiusU * 1.5 - 0.55);
    } else if (u < 0.95) {
      const t01 = (u - 0.55) / 0.4;
      y = baseY + poleU - t01 * poleU;
      radius = ringRadiusU * 1.5;
    } else {
      const t01 = (u - 0.95) / 0.05;
      y = baseY;
      radius = ringRadiusU * 1.5 - t01 * (ringRadiusU * 1.5 - 0.55);
    }
    // The ring squeezes the return path where it sits — a cartoon of the flux
    // it is excluding, scaled by how strongly it is still coupled.
    const near = Math.exp(-Math.abs(y - yRing) * 0.9);
    radius *= 1 + near * kNorm * 0.45;
    pushParticle(Math.cos(a) * radius, y, Math.sin(a) * radius, 3.0 + Math.random());
  }
  return true;
};

/** Mirrors posJumpingRing in particle-compute.wgsl. */
export function integrateJumpingRing(
  p: { phase: number },
  idx: number,
  t: number,
  irN = 0,
  hN = 0,
  kN = 0
): [number, number, number] {
  const phase = p.phase;
  // -4 / 12.5 / 2.8 mirror RING_SCENE baseY / poleU / ringRadiusU in
  // devices/quanta/jumping-ring.ts (device-local render units, not metres).
  const baseY = -4.0;
  const poleU = 12.5;
  const ringR = 2.8;
  const coreR = 0.55;
  const outerR = ringR * 1.5;
  const yRing = baseY + hN * poleU;
  const u = (((t * (0.3 + irN * 0.9) + phase) % 1) + 1) % 1;

  if (idx % 5 === 0) {
    const a = u * 6.28318 + t * (1.0 + irN * 4.0);
    return [
      Math.cos(a) * ringR,
      yRing + Math.sin(t * 9.0 + phase * 30.0) * 0.12 * irN,
      Math.sin(a) * ringR
    ];
  }

  const a = ((((idx * 0.618) % 1) + 1) % 1) * 6.28318;
  let y: number;
  let radius: number;
  if (u < 0.45) {
    y = baseY + (u / 0.45) * poleU;
    radius = coreR;
  } else if (u < 0.55) {
    y = baseY + poleU;
    radius = coreR + ((u - 0.45) / 0.1) * (outerR - coreR);
  } else if (u < 0.95) {
    y = baseY + poleU - ((u - 0.55) / 0.4) * poleU;
    radius = outerR;
  } else {
    y = baseY;
    radius = outerR + ((u - 0.95) / 0.05) * (coreR - outerR);
  }
  const near = Math.exp(-Math.abs(y - yRing) * 0.9);
  radius *= 1 + near * kN * 0.45;
  return [Math.cos(a) * radius, y, Math.sin(a) * radius];
}

export const mesh: DeviceDrawModule['mesh'] = (s) => buildJumpingRingMesh(
  Math.min(1, (s?.ringHeightM ?? 0) / RING.poleHeightM),
  Math.min(1, Math.abs(s?.ringCurrentA ?? 0) / RING.iRingMaxA),
  Math.min(1, Math.abs(s?.ringPrimaryIA ?? 0) / RING.iPrimaryMaxA),
  Math.min(1, (s?.ringCouplingK ?? RING.couplingK0) / RING.couplingK0)
);

export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) => integrateJumpingRing({ phase }, idx, t, p[0], p[1], p[2]);
