// ============================================================================
// FXAA — single-pass edge smoothing on the finished image
// ============================================================================
// Runs on every frame the TAA resolve did not: overview at any tier, focus at
// `medium` / `low`, and `?taa=0`. Written from the FXAA 3.11 "quality"
// algorithm (Lottes, NVIDIA 2011): find the edge a pixel sits on from luma
// contrast, walk along it both ways to its ends, and shift the sample across
// the edge by how far along the staircase step the pixel is.
//
// Reads the composite's display-encoded output, not linear light: the contrast
// thresholds and the half-way blend are meant in the space the eye compares.
// The composite writes that into an intermediate (outputTransfer 2) and this
// pass writes the canvas through its non-sRGB view.
//
// Bindings — see docs/BINDINGS.md ("fxaa" group):
//   0 composited image (display-encoded)   1 filtering sampler

@group(0) @binding(0) var fxaaTex: texture_2d<f32>;
@group(0) @binding(1) var fxaaSampler: sampler;

/// Contrast below this share of the local maximum is not an edge.
const EDGE_RELATIVE: f32 = 0.125;
/// …nor is contrast below this. Above the film grain (up to ±0.014 in
/// `drama`), so grain stays grain.
const EDGE_ABSOLUTE: f32 = 0.0625;
/// How much of an isolated sub-pixel feature is smoothed away: full removes
/// 1 px field lines, none leaves them crawling.
const SUBPIXEL: f32 = 0.5;
const SEARCH_STEPS: i32 = 10;

struct FragInput {
  @location(0) uv: vec2f,
}

fn fxaaColor(uv: vec2f) -> vec3f {
  return textureSampleLevel(fxaaTex, fxaaSampler, uv, 0.0).rgb;
}

fn fxaaLuma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.299, 0.587, 0.114));
}

fn lumaAt(uv: vec2f) -> f32 {
  return fxaaLuma(fxaaColor(uv));
}

/// Pixels the edge walk advances at step `i`: one by one near the pixel, then
/// in longer strides (bilinear taps read two pixels each).
fn searchStride(i: i32) -> f32 {
  if (i < 4) { return 1.0; }
  if (i < 7) { return 2.0; }
  return 4.0;
}

@fragment
fn main(input: FragInput) -> @location(0) vec4f {
  let uv = input.uv;
  let px = 1.0 / vec2f(textureDimensions(fxaaTex, 0));

  let color = fxaaColor(uv);
  let m = fxaaLuma(color);
  let n = lumaAt(uv + vec2f(0.0, -px.y));
  let s = lumaAt(uv + vec2f(0.0, px.y));
  let w = lumaAt(uv + vec2f(-px.x, 0.0));
  let e = lumaAt(uv + vec2f(px.x, 0.0));

  let hi = max(m, max(max(n, s), max(w, e)));
  let lo = min(m, min(min(n, s), min(w, e)));
  let range = hi - lo;
  if (range < max(EDGE_ABSOLUTE, hi * EDGE_RELATIVE)) {
    return vec4f(color, 1.0);
  }

  let nw = lumaAt(uv + vec2f(-px.x, -px.y));
  let ne = lumaAt(uv + vec2f(px.x, -px.y));
  let sw = lumaAt(uv + vec2f(-px.x, px.y));
  let se = lumaAt(uv + vec2f(px.x, px.y));

  // Second differences along each axis: the edge runs across the stronger one.
  let across = abs(nw + sw - 2.0 * w) + 2.0 * abs(n + s - 2.0 * m) + abs(ne + se - 2.0 * e);
  let along = abs(nw + ne - 2.0 * n) + 2.0 * abs(w + e - 2.0 * m) + abs(sw + se - 2.0 * s);
  let horizontal = across >= along;

  // The neighbour on the other side of the edge, and the edge's own luma.
  let before = select(w, n, horizontal);
  let after = select(e, s, horizontal);
  let gradBefore = abs(before - m);
  let gradAfter = abs(after - m);
  let towardBefore = gradBefore >= gradAfter;
  let acrossStep = select(vec2f(px.x, 0.0), vec2f(0.0, px.y), horizontal) * select(1.0, -1.0, towardBefore);
  let edgeLuma = 0.5 * (m + select(after, before, towardBefore));
  let endThreshold = 0.25 * max(gradBefore, gradAfter);

  // Walk the line between the two pixels until the luma leaves the edge's.
  let alongStep = select(vec2f(0.0, px.y), vec2f(px.x, 0.0), horizontal);
  let start = uv + acrossStep * 0.5;
  var distA = 0.0;
  var distB = 0.0;
  var endA = 0.0;
  var endB = 0.0;
  var doneA = false;
  var doneB = false;
  for (var i = 0; i < SEARCH_STEPS; i++) {
    let stride = searchStride(i);
    if (!doneA) {
      distA += stride;
      endA = lumaAt(start - alongStep * distA) - edgeLuma;
      doneA = abs(endA) >= endThreshold;
    }
    if (!doneB) {
      distB += stride;
      endB = lumaAt(start + alongStep * distB) - edgeLuma;
      doneB = abs(endB) >= endThreshold;
    }
    if (doneA && doneB) { break; }
  }

  // Half a pixel at the near end of the step, nothing at its middle — and
  // nothing when that end bends the other way (this pixel is already right).
  let nearEnd = select(endB, endA, distA < distB);
  let bends = (m - edgeLuma < 0.0) != (nearEnd < 0.0);
  let edgeShift = select(0.0, 0.5 - min(distA, distB) / (distA + distB), bends);

  // Sub-pixel features: how far this pixel is from its 3×3 average.
  let average = (2.0 * (n + s + w + e) + nw + ne + sw + se) / 12.0;
  let isolated = smoothstep(0.0, 1.0, clamp(abs(average - m) / range, 0.0, 1.0));
  let shift = max(edgeShift, isolated * isolated * SUBPIXEL);

  return vec4f(fxaaColor(uv + acrossStep * shift), 1.0);
}
