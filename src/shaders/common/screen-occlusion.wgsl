// Screen-space terms read from the scene depth: SSAO and contact shadow.
// Shared by the composite (frames without TAA) and passes/scene-shade.wgsl
// (frames with it, where they have to be in the image before the resolve).
// Needs common/bloom-params.wgsl.
//
// Every depth constant here is in raw depth-buffer units (0 at the camera's
// near plane, 1 at its far plane), so they are tied to its projection.

fn hash21(p: vec2f) -> f32 {
  let h = dot(p, vec2f(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

fn sampleDepth(depthTex: texture_depth_2d, uv: vec2f) -> f32 {
  let texDim = textureDimensions(depthTex, 0);
  let coord = vec2i(clamp(uv * vec2f(texDim), vec2f(0.0), vec2f(texDim) - vec2f(1.0)));
  return textureLoad(depthTex, coord, 0);
}

/// Contact shadow of everything more than a few units from the camera.
const CONTACT_GROUND: f32 = 0.35;

fn contactShadow(depthTex: texture_depth_2d, uv: vec2f, depth: f32, params: BloomParams) -> f32 {
  if (params.contactShadow < 0.01) { return 0.0; }
  let texDim = textureDimensions(depthTex, 0);
  let ts = vec2f(1.0 / f32(texDim.x), 1.0 / f32(texDim.y));
  let r = max(params.radius * 1.4, 1.5);
  let dx1 = sampleDepth(depthTex, uv + vec2f(ts.x * r, 0.0));
  let dx2 = sampleDepth(depthTex, uv - vec2f(ts.x * r, 0.0));
  let dy1 = sampleDepth(depthTex, uv + vec2f(0.0, ts.y * r));
  let dy2 = sampleDepth(depthTex, uv - vec2f(0.0, ts.y * r));
  let grad = abs(depth - dx1) + abs(depth - dx2) + abs(depth - dy1) + abs(depth - dy2);
  let crease = smoothstep(0.003, 0.0275, grad) * (1.0 - smoothstep(0.96, 0.9995, depth));
  let ground = smoothstep(0.775, 0.96, depth) * CONTACT_GROUND;
  return clamp(crease + ground, 0.0, 1.0) * params.contactShadow;
}

/// `1 - contactShadow` where there is no crease and the ground term is
/// saturated: a constant over nearly the whole frame. scene-shade.wgsl leaves
/// it to the composite, so bloom thresholds the same scene with and without TAA.
/// Not on `?color=legacy`: its 8-bit scene cannot hold the values above 1 that
/// dividing by it makes.
fn contactFloor(params: BloomParams) -> f32 {
  if (params.contactShadow < 0.01 || params.outputTransfer < 0.5) { return 1.0; }
  return 1.0 - CONTACT_GROUND * params.contactShadow;
}

fn ssao(depthTex: texture_depth_2d, uv: vec2f, depth: f32, params: BloomParams) -> f32 {
  if (params.ssaoStrength < 0.01) { return 1.0; }
  let texDim = textureDimensions(depthTex, 0);
  let ts = vec2f(1.0 / f32(texDim.x), 1.0 / f32(texDim.y));
  let r = max(params.radius * 2.2, 2.0);
  var occ = 0.0;
  let seed = hash21(uv * vec2f(1920.0, 1080.0));
  for (var i = 0; i < 6; i++) {
    let angle = seed * 6.28318 + f32(i) * 1.047197;
    let offset = vec2f(cos(angle), sin(angle)) * ts * r;
    let dSample = sampleDepth(depthTex, uv + offset);
    if (dSample > depth + 0.00075) { occ += 1.0; }
  }
  let ao = 1.0 - (occ / 6.0) * params.ssaoStrength * 0.55;
  return clamp(ao, 0.45, 1.0);
}
