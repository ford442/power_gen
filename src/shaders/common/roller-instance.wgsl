// =============================================================
// SEG enhanced roller instance + roller compute uniforms
// =============================================================

struct RollerInstance {
  position: vec3f,
  ringIndex: f32,
  rotation: vec4f,
  copperColor: vec3f,
  greenEmissive: f32,
}

// Packed by segUpdateDynamics (devices/core/seg-update.ts); the two phase
// vectors come from packRingPhases (seg-kinematics.ts), wrapped to [0, 2π).
struct RollerUniforms {
  speedMult: f32,
  prototypePreset: f32,
  segOmega: f32,
  _pad: f32,
  // Orbit angle of each ring's rollers: session SEG phase × ring.speed.
  ringOrbit: vec4f,
  // That angle × R/r: the ring's share of every roller's spin.
  ringSpin: vec4f,
}
