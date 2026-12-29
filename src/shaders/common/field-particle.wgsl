// =============================================================
// SEG field-line / energy-arc particle layout (32 B)
// Used by field-advect compute and field particle draw paths.
// =============================================================

struct FieldParticle {
  posX: f32,
  posY: f32,
  posZ: f32,
  velX: f32,
  velY: f32,
  velZ: f32,
  life: f32,
  strength: f32,
}

struct FieldUniforms {
  time: f32,
  speedMult: f32,
  // A float, like the rest: seg-update.ts writes one Float32Array.
  particleCount: f32,
  // Roller rings in the layout, and their orbit radii (scene units).
  ringCount: f32,
  ringRadii: vec4f,
}
