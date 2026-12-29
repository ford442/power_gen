// AUTO-GENERATED from physics/constants.json (segLayers) — do not edit.
// Regenerate: npm run codegen:constants

import type { SegLayer } from './seg-layers';

/** Where every number of SEG_LAYERS comes from. */
export const SEG_LAYER_SOURCES: Record<SegLayer['id'], { densityKgM3: string; muR: string; conductivitySm: string; remanenceT?: string }> = {
  neodymium: {
    "densityKgM3": "Neodymium, near room temperature: 7.007 g/cm3 (en.wikipedia.org/wiki/Neodymium)",
    "muR": "Molar susceptibility +5628e-6 cm3/mol at 287.7 K (en.wikipedia.org/wiki/Neodymium), as 1 + 4 pi chi_m rho / M",
    "conductivitySm": "Resistivity 643 nOhm m at room temperature (en.wikipedia.org/wiki/Neodymium)"
  },
  dielectric: {
    "densityKgM3": "Nylon 66: 1.14 g/cm3 (en.wikipedia.org/wiki/Nylon_66)",
    "muR": "Non-magnetic polymer; |mu_r - 1| is of order 1e-5",
    "conductivitySm": "BASF Ultramid A3K data sheet: volume resistivity 1e13 Ohm m, dry"
  },
  magnet: {
    "densityKgM3": "Arnold Magnetic Technologies N52 data sheet (151021): 7.6 g/cm3",
    "muR": "Recoil permeability of sintered NdFeB, 1.05 (en.wikipedia.org/wiki/Neodymium_magnet)",
    "conductivitySm": "Arnold N52 data sheet: 150 microOhm cm parallel to the magnetization (130 across)",
    "remanenceT": "Arnold N52 data sheet: 1.42 / 1.45 / 1.48 T min / nominal / max; the model uses the maximum"
  },
  copper: {
    "densityKgM3": "CRC Handbook of Chemistry and Physics: 8.96 g/cm3",
    "muR": "Molar susceptibility -5.46e-6 cm3/mol (en.wikipedia.org/wiki/Copper): diamagnetic",
    "conductivitySm": "Resistivity 16.78 nOhm m at 20 C (en.wikipedia.org/wiki/Copper)"
  }
};

export const SEG_LAYER_ORDER_SOURCE = "US 9,871,431 B2, claim 12";
export const SEG_LAYER_ORDER_ALTERNATIVE = "Roschin & Godin (rexresearch.com/roschin/roschin.htm), of Searl's design: neodymium, nylon, iron, titanium";
export const ROSCHIN_RING_SOURCE = "Roschin & Godin, rexresearch.com/roschin/roschin.htm";
