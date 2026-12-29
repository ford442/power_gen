/**
 * codegen-seg-layers.mjs — physics/constants.json `segLayers` (the four layers of
 * a Searl roller and stator ring) → TypeScript data, its citations, and WGSL.
 *
 * Used by scripts/codegen-physics-constants.mjs. The C++ plant has no use for the
 * table, so constants.h (and with it the committed WASM) does not carry it.
 * The citations are their own file: only the lazy ring-details panel shows them,
 * and the entry chunk must not pay for the text.
 */

const VALUES = ['densityKgM3', 'muR', 'conductivitySm'];

/** @returns {string[]} what is wrong with the table; empty when it is usable. */
export function validateSegLayers(data) {
  const { layers, fractionsAssumed, roschin } = data.segLayers;
  const errors = [];
  const bad = (msg) => errors.push(`segLayers.${msg}`);
  if (fractionsAssumed !== true) bad('fractionsAssumed must stay true: no source documents a layer thickness');
  if (layers[0].rInner !== 0) bad(`layers[0].rInner = ${layers[0].rInner}; the first layer starts at 0`);
  if (layers[layers.length - 1].rOuter !== 1) bad('the last layer must end at 1');
  layers.forEach((l, i) => {
    if (!(l.rOuter > l.rInner)) bad(`${l.id} is empty (${l.rInner}..${l.rOuter})`);
    if (i > 0 && l.rInner !== layers[i - 1].rOuter) bad(`gap or overlap between ${layers[i - 1].id} and ${l.id}`);
    const cited = l.remanenceT === null ? VALUES : [...VALUES, 'remanenceT'];
    for (const key of cited) {
      if (!(l[key] > 0)) bad(`${l.id}.${key} = ${l[key]} must be positive`);
      if (!l.sources[key]) bad(`${l.id}.sources.${key} is missing`);
    }
  });
  const magnets = layers.filter((l) => l.remanenceT !== null);
  if (magnets.length !== 1) bad('exactly one layer is a permanent magnet');
  const m = data.segMagnet;
  if (magnets[0]?.remanenceT !== m.Br || magnets[0]?.muR !== m.mu_r) {
    bad(`${magnets[0]?.id}: remanenceT / muR must equal segMagnet.Br / mu_r (${m.Br}, ${m.mu_r})`);
  }
  if (!(roschin.foilThicknessM > 0 && roschin.remanenceT > 0)) bad('roschin: foilThicknessM and remanenceT must be positive');
  return errors;
}

const HEADER = `// AUTO-GENERATED from physics/constants.json (segLayers) — do not edit.
// Regenerate: npm run codegen:constants
`;

export function emitSegLayersTs(data) {
  const { layers, roschin } = data.segLayers;
  const rows = layers.map((l) => `  {
    id: '${l.id}', name: '${l.name}', material: '${l.material}',
    rInner: ${l.rInner}, rOuter: ${l.rOuter},
    densityKgM3: ${l.densityKgM3}, muR: ${l.muR}, conductivitySm: ${l.conductivitySm}, remanenceT: ${l.remanenceT},
    capColor: { showroom: [${l.capColor.showroom.join(', ')}], lab: [${l.capColor.lab.join(', ')}] }
  }`);
  return `${HEADER}
export interface SegLayer {
  id: '${layers.map((l) => l.id).join("' | '")}';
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
${rows.join(',\n')}
];

/** Index of the permanent-magnet layer and of the outer copper in SEG_LAYERS. */
export const SEG_LAYER_MAGNET = ${layers.findIndex((l) => l.remanenceT !== null)};
export const SEG_LAYER_COPPER = ${layers.findIndex((l) => l.id === 'copper')};

/** The converter Roschin and Godin describe: a magnet body in copper foil, no layers. */
export const ROSCHIN_RING = {
  remanenceT: ${roschin.remanenceT},
  foilThicknessM: ${roschin.foilThicknessM},
  statorMagnetMassKg: ${roschin.statorMagnetMassKg}
} as const;
`;
}

export function emitSegLayerSourcesTs(data) {
  const { layers, orderSource, orderAlternative, roschin } = data.segLayers;
  const rows = layers.map((l) => `  ${l.id}: ${JSON.stringify(l.sources, null, 2).replace(/\n/g, '\n  ')}`);
  return `${HEADER}
import type { SegLayer } from './seg-layers';

/** Where every number of SEG_LAYERS comes from. */
export const SEG_LAYER_SOURCES: Record<SegLayer['id'], { densityKgM3: string; muR: string; conductivitySm: string; remanenceT?: string }> = {
${rows.join(',\n')}
};

export const SEG_LAYER_ORDER_SOURCE = ${JSON.stringify(orderSource)};
export const SEG_LAYER_ORDER_ALTERNATIVE = ${JSON.stringify(orderAlternative)};
export const ROSCHIN_RING_SOURCE = ${JSON.stringify(roschin.source)};
`;
}

const f = (n) => (Number.isInteger(n) ? `${n}.0` : String(n));

export function emitSegLayersWgsl(data) {
  const { layers } = data.segLayers;
  const last = layers.length - 1;
  const cases = (preset) => layers.map((l, i) => {
    const label = i === last ? 'default' : `case ${i}u`;
    return `      ${label}: { return vec3f(${l.capColor[preset].map(f).join(', ')}); }`;
  }).join('\n');
  const steps = layers.slice(0, last).map((l, i) => `  if (fraction < SEG_LAYER_R${i + 1}) { return ${i}u; }`);
  return `${HEADER}
// Outer edge of each layer, as a fraction of the roller radius / ring width (assumed).
${layers.slice(0, last).map((l, i) => `const SEG_LAYER_R${i + 1}: f32 = ${f(l.rOuter)}; // ${l.id}`).join('\n')}
const SEG_LAYER_MAGNET: u32 = ${layers.findIndex((l) => l.remanenceT !== null)}u;

fn segLayerAt(fraction: f32) -> u32 {
${steps.join('\n')}
  return ${last}u;
}

fn segLayerColor(layerId: u32, lab: bool) -> vec3f {
  if (lab) {
    switch(layerId) {
${cases('lab')}
    }
  }
  switch(layerId) {
${cases('showroom').replace(/^ {2}/gm, '')}
  }
}
`;
}
