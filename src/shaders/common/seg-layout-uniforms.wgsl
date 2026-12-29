// =============================================================
// Packed SEG layout uniforms — must match packSEGLayoutUniforms (seg-layout.js)
// =============================================================

struct SEGLayoutRing {
  count: f32,
  fullCount: f32,
  orbitRadius: f32,
  rollerRadius: f32,
  rollerHeight: f32,
  speed: f32,
  statorInner: f32,
  statorOuter: f32,
  rollerOffset: f32,
  solid: f32, // 1 = no layers: one magnet body in copper foil (Roschin–Godin)
  pole: f32,  // +1 = the stator ring is north up and its rollers south up; -1 the reverse
  _pad2: f32,
}

struct SEGLayoutUniforms {
  worldScale: f32,
  ringCount: f32,
  totalRollers: f32,
  maxRollers: f32,
  refRollerRadius: f32,
  refRollerHeight: f32,
  statorHeight: f32,
  fluxLinesPerRing: f32,
  ring0: SEGLayoutRing,
  ring1: SEGLayoutRing,
  ring2: SEGLayoutRing,
}
