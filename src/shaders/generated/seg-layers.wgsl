// AUTO-GENERATED from physics/constants.json (segLayers) — do not edit.
// Regenerate: npm run codegen:constants

// Outer edge of each layer, as a fraction of the roller radius / ring width (assumed).
const SEG_LAYER_R1: f32 = 0.3; // neodymium
const SEG_LAYER_R2: f32 = 0.52; // dielectric
const SEG_LAYER_R3: f32 = 0.74; // magnet
const SEG_LAYER_MAGNET: u32 = 2u;

fn segLayerAt(fraction: f32) -> u32 {
  if (fraction < SEG_LAYER_R1) { return 0u; }
  if (fraction < SEG_LAYER_R2) { return 1u; }
  if (fraction < SEG_LAYER_R3) { return 2u; }
  return 3u;
}

fn segLayerColor(layerId: u32, lab: bool) -> vec3f {
  if (lab) {
    switch(layerId) {
      case 0u: { return vec3f(0.62, 0.64, 0.66); }
      case 1u: { return vec3f(0.9, 0.88, 0.82); }
      case 2u: { return vec3f(0.55, 0.56, 0.58); }
      default: { return vec3f(0.78, 0.79, 0.8); }
    }
  }
  switch(layerId) {
    case 0u: { return vec3f(0.74, 0.76, 0.78); }
    case 1u: { return vec3f(0.92, 0.9, 0.85); }
    case 2u: { return vec3f(0.88, 0.89, 0.91); }
    default: { return vec3f(0.85, 0.55, 0.28); }
  }
}
