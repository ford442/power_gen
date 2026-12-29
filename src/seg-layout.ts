// ============================================================================
// SEG Parameterized Layout
// ============================================================================
// Literature-grounded roller/stator geometry for the Searl Effect Generator.
//
// References:
//   - Searl documented configuration: 10 / 25 / 35 rollers (inner/middle/outer)
//     (rexresearch.com/searl4/searl4.htm)
//   - Roschin–Godin converter: one stator about 1 m across, 1 mm air gap, 1 T
//     magnets in 0.8 mm copper foil, no layers (rexresearch.com/roschin/roschin.htm).
//     The paper gives no roller count, only that D/d is a whole number of at
//     least 12; 12 is our reading. It gives no stator cross-section either.
//
// Ring and roller sizes below are DERIVED from the counts, the gap and an
// assumed outer orbit. They are not measurements of a prototype.
//
// Derivation rule (single gap/ratio constraint):
//   - A roller ring of count N orbiting at radius R with air gap g has roller
//     diameter d = 2R·sin(π/N) - g: neighbours are separated by the chord
//     between their centres, not by the arc (the arc rule made ten inner
//     rollers 2.4 mm too wide, so they cut into each other).
//   - The stator ring beneath each roller orbit has a square cross-section of
//     side h_s, so stator radial thickness = stator height = h_s.
//   - Starting from the central shaft and working outward, each successive
//     roller orbit sits just outside the previous stator ring plus the air gap:
//       R_i = (R_{i-1} + r_{i-1} + h_s + 1.5g) / (1 - sin(π/N_i))
//       r_i = R_i·sin(π/N_i) - g/2
//   - h_s is chosen per preset so the outermost ring lands at the documented
//     scale (Searl ~1.5 m outer radius, Roschin–Godin ~0.5 m radius).
//
// Quality scaling preserves radii and roller sizes; only rendered counts are
// decimated, so proportions never break.
// ============================================================================

import type { SegLayout, SegLayoutRing } from './devices/types';
import { segRingPole } from './physics/seg-roller-plant';
import { SEG_INNER_RING_SPEED, ringOrbitAngle, rollerBaseAngle } from './seg-kinematics';

export const MAX_RINGS = 3;
export const MAX_ROLLERS = 72; // next multiple of 8 above 70 (10+25+35)
export const MAX_FLUX_LINES = 168; // 3 rings × 56 lines (dense RK4 field viz)

// Canonical roller mesh dimensions (generatePoleBandedRoller reference).
export const REF_ROLLER_RADIUS = 0.75;
export const REF_ROLLER_HEIGHT = 2.8;

// Uniform buffer: 64 floats (256 bytes), see packSEGLayoutUniforms().
export const SEG_LAYOUT_UNIFORM_FLOATS = 64;
export const SEG_LAYOUT_UNIFORM_BYTES = SEG_LAYOUT_UNIFORM_FLOATS * 4;
export const SEG_LAYOUT_RING_STRIDE = 12;

export type SegLayoutPresetName = 'searl' | 'roschin' | 'legacy';

export const SEG_LAYOUT_PRESETS: Record<SegLayoutPresetName, SegLayoutPresetName> = {
  searl: 'searl',
  roschin: 'roschin',
  legacy: 'legacy'
};

interface PresetDef {
  counts: number[];
  gapM: number;
  shaftRadiusM: number;
  targetOuterRadiusM: number;
  worldScale: number;
  rollerHeightRatio: number;
  fluxLinesPerRing: number;
  name: string;
  laminated: boolean;
}

const PRESET_DEFS: Record<SegLayoutPresetName, PresetDef> = {
  searl: {
    // Documented Searl roller counts, inner → outer.
    counts: [10, 25, 35],
    gapM: 0.003,          // ~3 mm air gap
    shaftRadiusM: 0.15,   // central shaft radius
    targetOuterRadiusM: 1.5,
    // World-space scale: meters → current scene units.
    // Searl device is ~3 m diameter; show it a bit larger than Roschin–Godin.
    worldScale: 2.0,
    rollerHeightRatio: 1.15, // rollers stand slightly taller than stator
    fluxLinesPerRing: 56,
    name: 'Searl 10/25/35',
    laminated: true
  },
  roschin: {
    counts: [12],
    gapM: 0.001,          // 1 mm gap measured by Roschin–Godin
    shaftRadiusM: 0.10,
    targetOuterRadiusM: 0.5,
    worldScale: 4.0,      // 1 m device still visible, smaller than Searl
    rollerHeightRatio: 1.15,
    fluxLinesPerRing: 56,
    name: 'Roschin–Godin 12',
    laminated: false
  },
  legacy: {
    // Previous hard-coded layout, retained for regression testing.
    counts: [8, 12, 16],
    gapM: 0.05,
    shaftRadiusM: 0.8,
    targetOuterRadiusM: 5.5,
    worldScale: 1.0,
    rollerHeightRatio: 3.5, // legacy tall rollers
    fluxLinesPerRing: 56,
    name: 'Legacy 8/12/16',
    laminated: true
  }
};

function solveStatorHeight(def: PresetDef): number {
  const { counts, gapM, shaftRadiusM, targetOuterRadiusM } = def;
  // Binary search for h_s that makes the outermost orbit radius match target.
  let lo = 0.001;
  let hi = targetOuterRadiusM;
  for (let iter = 0; iter < 48; iter++) {
    const mid = (lo + hi) * 0.5;
    const rings = deriveRingsFromShaft(shaftRadiusM, mid, gapM, counts);
    const outerR = rings[rings.length - 1].orbitRadiusM;
    if (outerR < targetOuterRadiusM) lo = mid;
    else hi = mid;
  }
  return (lo + hi) * 0.5;
}

interface DerivedRing {
  index: number;
  count: number;
  orbitRadiusM: number;
  rollerRadiusM: number;
  rollerDiameterM: number;
  gapM: number;
}

function deriveRingsFromShaft(shaftR: number, h_s: number, gap: number, counts: number[]): DerivedRing[] {
  const rings: DerivedRing[] = [];
  let prevR = shaftR;
  let prevRollerR = 0;
  for (let i = 0; i < counts.length; i++) {
    const N = counts[i];
    // Chord between neighbouring centres is 2R·sin(π/N); d = chord − gap.
    const chordHalf = Math.sin(Math.PI / N);
    const R = (prevR + prevRollerR + h_s + 1.5 * gap) / (1 - chordHalf);
    const rollerR = R * chordHalf - gap * 0.5;
    const rollerD = rollerR * 2;
    rings.push({
      index: i,
      count: N,
      orbitRadiusM: R,
      rollerRadiusM: rollerR,
      rollerDiameterM: rollerD,
      gapM: gap
    });
    prevR = R;
    prevRollerR = rollerR;
  }
  return rings;
}

function decimateCount(count: number, qualityScale: number): number {
  // Monotonic decimation: full counts → ~50% → ~60% of half → minimal.
  // Searl 10/25/35 lands at 70 → 36 → 21 → 9 rollers.
  if (qualityScale >= 0.75) return count;
  if (qualityScale >= 0.45) return Math.max(3, Math.round(count * 0.5));
  if (qualityScale >= 0.25) return Math.max(2, Math.round(count * 0.6));
  return Math.max(1, Math.round(count * 0.15));
}

/**
 * Compute the full SEG layout for a preset and quality level.
 *
 * @param presetName - 'searl', 'roschin', or 'legacy'
 * @param qualityScale - 0..1; lower values decimate roller counts
 */
export function computeSEGLayout(presetName: string = SEG_LAYOUT_PRESETS.searl, qualityScale = 1.0): SegLayout {
  const def = PRESET_DEFS[presetName as SegLayoutPresetName] || PRESET_DEFS[SEG_LAYOUT_PRESETS.searl];
  const h_s = solveStatorHeight(def);
  const fullRings = deriveRingsFromShaft(def.shaftRadiusM, h_s, def.gapM, def.counts);

  const quality = Math.max(0, Math.min(1, qualityScale));
  const rings: SegLayoutRing[] = fullRings.map((r, i) => {
    const effectiveCount = decimateCount(r.count, quality);
    const rollerHeightM = r.rollerDiameterM * def.rollerHeightRatio;
    const statorOuterM = r.orbitRadiusM - r.rollerRadiusM - def.gapM;
    const statorInnerM = i === 0
      ? def.shaftRadiusM
      : fullRings[i - 1].orbitRadiusM + fullRings[i - 1].rollerRadiusM + def.gapM;

    // Speed ratio: angular velocity falls with radius so tangential speeds are
    // roughly comparable, inner ring still fastest (matches documented behaviour).
    const speed = SEG_INNER_RING_SPEED * (fullRings[0].orbitRadiusM / r.orbitRadiusM);

    return {
      index: i,
      fullCount: r.count,
      count: effectiveCount,
      orbitRadiusM: r.orbitRadiusM,
      rollerRadiusM: r.rollerRadiusM,
      rollerDiameterM: r.rollerDiameterM,
      rollerHeightM,
      statorInnerM,
      statorOuterM,
      statorHeightM: h_s,
      statorY: 0.0,
      gapM: def.gapM,
      speed
    };
  });

  const totalRollers = rings.reduce((s, r) => s + r.count, 0);
  const outerRadiusM = fullRings[fullRings.length - 1].orbitRadiusM;
  const innerRadiusM = fullRings[0].orbitRadiusM;

  // Camera framing derived from actual outer radius. Both renderers now apply
  // it (applySegFraming); WebGL2 used the stock [0, 3, 8] and cropped the rollers (#280 B4).
  // Looks down at 48°: lower, each ring's front rollers hide the stator behind them.
  const cameraOffset = [
    0,
    outerRadiusM * def.worldScale * 3.05,
    outerRadiusM * def.worldScale * 2.75
  ];

  // Base plate is 1.5× the outer roller orbit in radius.
  const basePlateRadiusM = outerRadiusM * 1.55;

  // Shaft dimensions scale with inner stator geometry.
  const shaftHeightM = h_s * 12;
  const shaftRadiusM = def.shaftRadiusM;

  return {
    name: def.name,
    preset: presetName,
    worldScale: def.worldScale,
    gapM: def.gapM,
    shaftRadiusM,
    shaftHeightM,
    statorHeightM: h_s,
    basePlateRadiusM,
    cameraOffset,
    rings,
    ringCount: rings.length,
    totalRollers,
    maxRollers: MAX_ROLLERS,
    maxRings: MAX_RINGS,
    fluxLinesPerRing: def.fluxLinesPerRing,
    totalFluxLines: def.fluxLinesPerRing * rings.length,
    outerRadiusM,
    innerRadiusM,
    rollerHeightRatio: def.rollerHeightRatio,
    laminated: def.laminated
  };
}

/**
 * Map a flat roller index to its ring and local index using the current layout.
 */
export function rollerIndexToRing(layout: SegLayout, flatIndex: number): { ring: SegLayoutRing; localIndex: number } | null {
  let offset = 0;
  for (const ring of layout.rings) {
    if (flatIndex < offset + ring.count) {
      return { ring, localIndex: flatIndex - offset };
    }
    offset += ring.count;
  }
  return null;
}

/**
 * World-space orbit radius for a ring.
 */
export function worldOrbitRadius(ring: SegLayoutRing, layout: SegLayout): number {
  return ring.orbitRadiusM * layout.worldScale;
}

/**
 * Pack layout parameters into the GPU uniform buffer consumed by SEG shaders.
 * Layout: header(8) + 3 × ringStride(12) floats — see multi-device-shaders.ts.
 */
/** Pack into `out` (zeroed first, so unused ring slots read 0) — refreshSEGLayout passes a reused one each frame. */
export function packSEGLayoutUniforms(
  layout: SegLayout,
  out = new Float32Array(SEG_LAYOUT_UNIFORM_FLOATS),
  polarity = 1
): Float32Array {
  const data = out;
  data.fill(0);
  data[0] = layout.worldScale;
  data[1] = layout.ringCount;
  data[2] = layout.totalRollers;
  data[3] = layout.maxRollers;
  data[4] = REF_ROLLER_RADIUS;
  data[5] = REF_ROLLER_HEIGHT;
  data[6] = layout.statorHeightM * layout.worldScale;
  data[7] = layout.fluxLinesPerRing;

  let rollerOffset = 0;
  for (let i = 0; i < MAX_RINGS; i++) {
    const base = 8 + i * SEG_LAYOUT_RING_STRIDE;
    const ring = layout.rings[i];
    if (!ring) {
      data[base + 8] = rollerOffset;
      continue;
    }
    const ws = layout.worldScale;
    data[base + 0] = ring.count;
    data[base + 1] = ring.fullCount;
    data[base + 2] = ring.orbitRadiusM * ws;
    data[base + 3] = ring.rollerRadiusM * ws;
    data[base + 4] = ring.rollerHeightM * ws;
    data[base + 5] = ring.speed;
    data[base + 6] = ring.statorInnerM * ws;
    data[base + 7] = ring.statorOuterM * ws;
    data[base + 8] = rollerOffset;
    data[base + 9] = layout.laminated ? 0 : 1;
    data[base + 10] = segRingPole(i, polarity);
    rollerOffset += ring.count;
  }
  return data;
}

/**
 * Roller centres [x0, z0, x1, z1, …] in scene units for the session's SEG
 * phase (seg-kinematics.ts) — the positions the mesh, the plan view, the
 * field sources and the coil pickup all read. `out` is reused when given.
 */
export function computeRollerPositionsXZ(phase: number, layout: SegLayout, out?: Float32Array): Float32Array {
  const positions = out ?? new Float32Array(MAX_ROLLERS * 2);
  let flat = 0;
  for (const ring of layout.rings) {
    const r = ring.orbitRadiusM * layout.worldScale;
    const orbit = ringOrbitAngle(ring, phase);
    for (let i = 0; i < ring.count; i++) {
      const angle = rollerBaseAngle(ring, i) + orbit;
      positions[flat * 2] = Math.cos(angle) * r;
      positions[flat * 2 + 1] = Math.sin(angle) * r;
      flat++;
    }
  }
  return positions;
}
