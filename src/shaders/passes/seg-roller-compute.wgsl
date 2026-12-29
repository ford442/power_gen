// SEG roller instance kinematics (GPU compute).
#include "common/roller-instance.wgsl"
#include "common/seg-layout-uniforms.wgsl"

@group(0) @binding(0) var<storage, read_write> rollers: array<RollerInstance>;
@group(0) @binding(1) var<uniform>             uniforms: RollerUniforms;
@group(0) @binding(2) var<uniform>             segLayout: SEGLayoutUniforms;

const PI: f32 = 3.14159265359;

// Colour of the end that is up. Every roller of a ring is the same way up:
// opposite to the ring it runs on, which is what holds it there.
fn poleTint(ring: SEGLayoutRing, lab: bool) -> vec3f {
  let isNorth = ring.pole < 0.0;
  if (lab) {
    return select(vec3f(0.48, 0.50, 0.54), vec3f(0.78, 0.80, 0.82), isNorth);
  }
  return select(vec3f(0.38, 0.45, 0.68), vec3f(0.92, 0.58, 0.35), isNorth);
}

fn ringForFlatIndex(idx: u32) -> SEGLayoutRing {
  if (idx >= u32(segLayout.ring2.rollerOffset)) { return segLayout.ring2; }
  if (idx >= u32(segLayout.ring1.rollerOffset)) { return segLayout.ring1; }
  return segLayout.ring0;
}

fn localIndexInRing(idx: u32, ring: SEGLayoutRing) -> u32 {
  return idx - u32(ring.rollerOffset);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= u32(segLayout.totalRollers)) { return; }

  let ring = ringForFlatIndex(idx);
  let localI = localIndexInRing(idx, ring);
  if (localI >= u32(ring.count)) { return; }

  var ringIdx: u32 = 0u;
  if (u32(ring.rollerOffset) == u32(segLayout.ring1.rollerOffset)) { ringIdx = 1u; }
  if (u32(ring.rollerOffset) == u32(segLayout.ring2.rollerOffset)) { ringIdx = 2u; }

  let count = u32(ring.count);
  let radius = ring.orbitRadius;
  let lab = uniforms.prototypePreset > 0.5;

  // Kinematics twin of seg-kinematics.ts: every roller of a ring shares the
  // ring's orbit angle, integrated on the CPU (phase += Ω·dt). Nothing here
  // multiplies time by a speed, so a drive change cannot move a roller.
  let baseAngle = (f32(localI) / f32(count)) * PI * 2.0 + f32(ringIdx) * 0.22;
  let angle = baseAngle + uniforms.ringOrbit[ringIdx];

  let x = cos(angle) * radius;
  let z = sin(angle) * radius;

  // No-slip rolling round the outside of the fixed ring: θ = angle × R/r.
  let gearRatio = radius / max(ring.rollerRadius, 1e-4);
  let halfAngle = (baseAngle * gearRatio + uniforms.ringSpin[ringIdx]) / 2.0;

  let emissive = min(0.04 * max(1.0, uniforms.speedMult * 0.5) + uniforms.speedMult * 0.02
    + uniforms.segOmega * 0.55, 1.0);

  var r: RollerInstance;
  r.position = vec3f(x, 0.0, z);
  r.ringIndex = f32(ringIdx);
  // Upright, spinning about its own axis the way it orbits (-Y: the orbit
  // angle runs x -> z). A tilted roller would sweep through the stator rings.
  r.rotation = vec4f(0.0, -sin(halfAngle), 0.0, cos(halfAngle));
  r.copperColor = poleTint(ring, lab);
  r.greenEmissive = emissive;

  rollers[idx] = r;
}
