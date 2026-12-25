// ============================================================================
// Temporal anti-aliasing resolve — ADR-0005 Workstream 2
// ============================================================================
// Runs after the scene has been shaded in full (passes/scene-shade.wgsl) and
// before bloom. The scene pass draws through a view-projection moved by a
// different fraction of a pixel each frame (visualizer/taa-jitter.ts), so
// every frame samples the picture somewhere else; blending them resolves
// edges. The matrices here are the *un-jittered* ones: reprojection must not
// follow the jitter, or it would undo it.
//
// No velocity buffer: the scene is a static rig orbited by the camera, so
// depth plus last frame's matrix recovers the motion of everything that is not
// itself moving. Rollers and additive particles do move. They are held by the
// colour box: history is clipped to what this frame's 3x3 neighbourhood shows,
// and the further it had to be pulled, the less it weighs.
//
// The numbers (BOX_SIGMA, REJECT_*, TAA_HISTORY_WEIGHT) were picked against
// 32x supersampled frames of the SEG at rest, spinning and orbited — see
// docs/LIGHTING_RIG.md → Anti-aliasing for the table and what each trades.
//
// Quality-gated to high/ultra in focus — see post-processing-config.ts (`taa`
// gate) and render-encode.ts. Not implemented on WebGL2 (docs/WEBGL2.md).
//
// Bindings — see docs/BINDINGS.md ("taaResolve" group):
//   0 scene colour (this frame)   1 history (last resolved frame)
//   2 filtering sampler           3 depth (resolved on MSAA frames)
//   4 TaaParams

struct TaaParams {
  invViewProj  : mat4x4f,  // clip → world, this frame
  prevViewProj : mat4x4f,  // world → clip, previous frame
  texelSize    : vec2f,    // 1 / scene texture size
  alpha        : f32,      // history weight (0 = no TAA)
  historyValid : f32,      // 0 on the first frame after a reset
}

@group(0) @binding(0) var taaSceneTex   : texture_2d<f32>;
@group(0) @binding(1) var taaHistoryTex : texture_2d<f32>;
@group(0) @binding(2) var taaSampler    : sampler;
@group(0) @binding(3) var taaDepthTex   : texture_depth_2d;
@group(0) @binding(4) var<uniform> taa  : TaaParams;

/// Half-width of the colour box in standard deviations of the neighbourhood.
/// Smaller ghosts less behind rollers and particles, but starts to clip the
/// edges the jitter resolves, which shows as shimmer.
const BOX_SIGMA: f32 = 1.25;
/// Clipped history loses weight as the clip distance goes from START to END
/// (in box diagonals); past END the pixel shows the current frame. Up to START
/// nothing: a still edge gets clipped that far by the jitter alone.
const REJECT_START: f32 = 0.1;
const REJECT_END: f32 = 0.5;

struct FragInput {
  @location(0) uv: vec2f,
}

/// Blend and box in a tonemapped space (Karis 2014): the scene is unclipped
/// HDR, where one 40.0 specular texel would own the average and flicker with
/// the jitter. YCoCg makes the box follow brightness, where most of the
/// contrast is, instead of three correlated channels.
fn toBlendSpace(c: vec3f) -> vec3f {
  let t = c / (1.0 + dot(c, vec3f(0.2126, 0.7152, 0.0722)));
  return vec3f(0.25 * t.r + 0.5 * t.g + 0.25 * t.b, 0.5 * (t.r - t.b), 0.5 * t.g - 0.25 * (t.r + t.b));
}

fn fromBlendSpace(c: vec3f) -> vec3f {
  let base = c.x - c.z;
  let t = max(vec3f(base + c.y, c.x + c.z, base - c.y), vec3f(0.0));
  return t / max(1.0 - dot(t, vec3f(0.2126, 0.7152, 0.0722)), 1e-3);
}

/**
 * Where this pixel was last frame, in UV space.
 *
 * Same NDC convention as ssr-compute.wgsl: the depth sample is NDC z directly,
 * and y is flipped between UV and NDC.
 */
fn reprojectUv(uv: vec2f, depth: f32) -> vec2f {
  let ndc = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  let world = taa.invViewProj * ndc;
  // A w at or below zero means the point is behind the previous eye; the
  // caller rejects it via the bounds test on the result.
  if (abs(world.w) < 1e-6) { return vec2f(-1.0); }
  let prevClip = taa.prevViewProj * vec4f(world.xyz / world.w, 1.0);
  if (prevClip.w <= 1e-6) { return vec2f(-1.0); }
  let prevNdc = prevClip.xy / prevClip.w;
  return vec2f(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
}

/// History through a Catmull-Rom filter in five bilinear taps (the corner
/// taps carry ~1 % and are dropped). Plain bilinear blurs a little more every
/// frame the camera moves.
fn sampleHistory(uv: vec2f) -> vec3f {
  let pos = uv / taa.texelSize;
  let center = floor(pos - 0.5) + 0.5;
  let f = pos - center;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let uv0 = (center - 1.0) * taa.texelSize;
  let uv12 = (center + w2 / w12) * taa.texelSize;
  let uv3 = (center + 2.0) * taa.texelSize;
  let up = w12.x * w0.y;
  let left = w0.x * w12.y;
  let mid = w12.x * w12.y;
  let right = w3.x * w12.y;
  let down = w12.x * w3.y;
  let sum = textureSampleLevel(taaHistoryTex, taaSampler, vec2f(uv12.x, uv0.y), 0.0).rgb * up
    + textureSampleLevel(taaHistoryTex, taaSampler, vec2f(uv0.x, uv12.y), 0.0).rgb * left
    + textureSampleLevel(taaHistoryTex, taaSampler, uv12, 0.0).rgb * mid
    + textureSampleLevel(taaHistoryTex, taaSampler, vec2f(uv3.x, uv12.y), 0.0).rgb * right
    + textureSampleLevel(taaHistoryTex, taaSampler, vec2f(uv12.x, uv3.y), 0.0).rgb * down;
  // The filter's negative lobes can undershoot next to a bright line.
  return max(sum / (up + left + mid + right + down), vec3f(0.0));
}

@fragment
fn main(input: FragInput) -> @location(0) vec4f {
  let last = vec2i(textureDimensions(taaSceneTex, 0)) - 1;
  let texel = clamp(vec2i(input.uv / taa.texelSize), vec2i(0), last);
  let scene = textureLoad(taaSceneTex, texel, 0);

  // Reset frame (mode switch, layout preset, lighting look, resize) — the
  // history is from a different scene, so show the current frame untouched.
  if (taa.historyValid < 0.5 || taa.alpha < 0.001) {
    return scene;
  }

  // 3x3 neighbourhood: the colour box, and the nearest surface in it. An
  // edge pixel is covered by the object in front on some jittered frames and
  // not on others; reprojecting with the nearest depth keeps it with the
  // object on all of them.
  let current = toBlendSpace(scene.rgb);
  var boxMin = current;
  var boxMax = current;
  var sum = current;
  var sumSq = current * current;
  var nearest = textureLoad(taaDepthTex, texel, 0);
  var nearestOffset = vec2f(0.0);
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) { continue; }
      let at = clamp(texel + vec2i(dx, dy), vec2i(0), last);
      let c = toBlendSpace(textureLoad(taaSceneTex, at, 0).rgb);
      boxMin = min(boxMin, c);
      boxMax = max(boxMax, c);
      sum += c;
      sumSq += c * c;
      let depth = textureLoad(taaDepthTex, at, 0);
      if (depth < nearest) {
        nearest = depth;
        nearestOffset = vec2f(at - texel) * taa.texelSize;
      }
    }
  }

  // Off-screen last frame (or behind the previous eye): nothing to blend
  // against, so no history term rather than a clamped-edge smear.
  let prevUv = reprojectUv(input.uv + nearestOffset, nearest) - nearestOffset;
  if (any(prevUv < vec2f(0.0)) || any(prevUv > vec2f(1.0))) {
    return scene;
  }

  // Tighten min/max to the bulk of the neighbourhood: one bright particle in
  // the corner no longer lets a whole roller's worth of old colour through.
  let mean = sum / 9.0;
  let sigma = sqrt(max(sumSq / 9.0 - mean * mean, vec3f(0.0)));
  boxMin = max(boxMin, mean - sigma * BOX_SIGMA);
  boxMax = min(boxMax, mean + sigma * BOX_SIGMA);

  let history = toBlendSpace(sampleHistory(prevUv));
  let clamped = clamp(history, boxMin, boxMax);
  let moved = length(clamped - history) / max(length(boxMax - boxMin), 1e-3);
  let alpha = taa.alpha * (1.0 - smoothstep(REJECT_START, REJECT_END, moved));
  return vec4f(fromBlendSpace(mix(current, clamped, alpha)), scene.a);
}
