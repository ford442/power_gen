import type { LayoutRegistrar } from '../types.js';
import { BGL } from '../generated/bind-group-layouts.js';

/** Sky, grid, anomaly walls, bloom stack, SSR, MSAA depth resolve. */
export function registerPostLayouts(r: LayoutRegistrar): void {
  r.bgl('sky', BGL.sky);
  r.pl('sky', ['frame', 'sky']);

  // Grid shaders bind nothing of their own: the frame group alone.
  r.pl('grid', ['frame']);

  r.bgl('anomalyWall', BGL.anomalyWall);
  r.pl('anomalyWall', ['frame', 'anomalyWall']);

  r.bgl('bloomExtract', BGL.bloomExtract);
  r.pl('bloomExtract', ['bloomExtract']);

  r.bgl('bloomBlur', BGL.bloomBlur);
  r.pl('bloomBlur', ['bloomBlur']);

  // Mip-chain bloom (linear colour pipeline, #223): prefilter / downsample /
  // upsample all share one shape — source mip, sampler, BloomParams, BloomLevel.
  r.bgl('bloomMip', BGL.bloomMip);
  r.pl('bloomMip', ['bloomMip']);

  r.bgl('bloomComposite', BGL.bloomComposite);
  r.pl('bloomComposite', ['bloomComposite']);

  r.bgl('ssr', BGL.ssr);
  r.pl('ssr', ['ssr']);

  // IBL GGX prefilter (ADR-0005 WS2): writes the octahedral roughness chain +
  // irradiance layer straight into the sampled array texture, one dispatch per
  // layer. See passes/ibl-prefilter-compute.wgsl.
  r.bgl('iblPrefilter', BGL.iblPrefilter);
  r.pl('iblPrefilter', ['iblPrefilter']);

  // Temporal AA resolve (ADR-0005 WS2) — see passes/taa-resolve.wgsl.
  r.bgl('taaResolve', BGL.taaResolve);
  r.pl('taaResolve', ['taaResolve']);

  // SSAO / contact shadow / SSR into the scene colour, ahead of the TAA resolve.
  r.bgl('sceneShade', BGL.sceneShade);
  r.pl('sceneShade', ['sceneShade']);

  // FXAA on the composited image, for the frames TAA does not resolve.
  r.bgl('fxaa', BGL.fxaa);
  r.pl('fxaa', ['fxaa']);

  r.bgl('depthResolve', BGL.depthResolve);
  r.pl('depthResolve', ['depthResolve']);
}
