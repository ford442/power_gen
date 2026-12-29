// AUTO-GENERATED from physics/constants.json (segLayers) — do not edit.
// Regenerate: npm run codegen:constants

export interface SegLayer {
  id: 'neodymium' | 'dielectric' | 'magnet' | 'copper';
  name: string;
  /** What the layer's name is taken to be; "(assumed)" where the source leaves it open. */
  material: string;
  /** Fractions of the roller radius / of the ring's radial width. ASSUMED: no source gives a thickness. */
  rInner: number;
  rOuter: number;
  densityKgM3: number;
  muR: number;
  conductivitySm: number;
  /** Tesla; null for a layer that is not a permanent magnet. */
  remanenceT: number | null;
  /** End-cap / top-face colour of both renderers. */
  capColor: { showroom: readonly [number, number, number]; lab: readonly [number, number, number] };
}

/** Inside → outside; the index is the layer id both shaders use. */
export const SEG_LAYERS: readonly SegLayer[] = [
  {
    id: 'neodymium', name: 'Neodymium', material: 'neodymium metal',
    rInner: 0, rOuter: 0.3,
    densityKgM3: 7007, muR: 1.0034, conductivitySm: 1555000, remanenceT: null,
    capColor: { showroom: [0.74, 0.76, 0.78], lab: [0.62, 0.64, 0.66] }
  },
  {
    id: 'dielectric', name: 'Dielectric', material: 'nylon 66 (assumed)',
    rInner: 0.3, rOuter: 0.52,
    densityKgM3: 1140, muR: 1, conductivitySm: 1e-13, remanenceT: null,
    capColor: { showroom: [0.92, 0.9, 0.85], lab: [0.9, 0.88, 0.82] }
  },
  {
    id: 'magnet', name: 'Magnet', material: 'sintered NdFeB N52 (assumed)',
    rInner: 0.52, rOuter: 0.74,
    densityKgM3: 7600, muR: 1.05, conductivitySm: 670000, remanenceT: 1.48,
    capColor: { showroom: [0.88, 0.89, 0.91], lab: [0.55, 0.56, 0.58] }
  },
  {
    id: 'copper', name: 'Copper', material: 'copper',
    rInner: 0.74, rOuter: 1,
    densityKgM3: 8960, muR: 0.99999, conductivitySm: 59600000, remanenceT: null,
    capColor: { showroom: [0.85, 0.55, 0.28], lab: [0.78, 0.79, 0.8] }
  }
];

/** Index of the permanent-magnet layer and of the outer copper in SEG_LAYERS. */
export const SEG_LAYER_MAGNET = 2;
export const SEG_LAYER_COPPER = 3;

/** The converter Roschin and Godin describe: a magnet body in copper foil, no layers. */
export const ROSCHIN_RING = {
  remanenceT: 1,
  foilThicknessM: 0.0008,
  statorMagnetMassKg: 110
} as const;
