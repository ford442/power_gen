// ============================================================================
// SSAO + contact shadow + SSR into the scene colour, before the TAA resolve
// ============================================================================
// The composite applies these three on frames without TAA. They are read from
// the scene depth, and while TAA runs that depth is rasterised with a
// different sub-pixel jitter every frame: applied after the resolve they would
// redraw every silhouette one pixel off, frame by frame, over an image whose
// edges the resolve just settled. So TAA frames apply them here, in place, and
// the resolve averages them with everything else.
//
// Drawn over the scene colour with blend `src + dst * src.a`: rgb is the
// reflection to add, alpha what the scene is multiplied by. Both are over
// `contactFloor`, which the composite multiplies back in (BloomParams.preShaded).
//
// Bindings — see docs/BINDINGS.md ("sceneShade" group):
//   0 BloomParams   1 depth (resolved on MSAA frames)   2 SSR reflection
//   3 filtering sampler

#include "common/bloom-params.wgsl"
#include "common/screen-occlusion.wgsl"

@group(0) @binding(0) var<uniform> params: BloomParams;
@group(0) @binding(1) var shadeDepthTex: texture_depth_2d;
@group(0) @binding(2) var shadeSsrTex: texture_2d<f32>;
@group(0) @binding(3) var shadeSampler: sampler;

struct FragInput {
  @location(0) uv: vec2f,
}

@fragment
fn main(input: FragInput) -> @location(0) vec4f {
  let depth = sampleDepth(shadeDepthTex, input.uv);
  let ao = ssao(shadeDepthTex, input.uv, depth, params);
  let shadow = contactShadow(shadeDepthTex, input.uv, depth, params);
  let floorInv = 1.0 / contactFloor(params);
  var refl = vec3f(0.0);
  if (params.ssrStrength > 0.001) {
    refl = textureSampleLevel(shadeSsrTex, shadeSampler, input.uv, 0.0).rgb * params.ssrStrength * ao;
  }
  return vec4f(refl * floorInv, ao * (1.0 - shadow) * floorInv);
}
