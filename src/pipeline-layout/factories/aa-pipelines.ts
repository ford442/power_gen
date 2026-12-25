/**
 * Anti-aliasing pipelines (docs/LIGHTING_RIG.md → Anti-aliasing). Plain
 * functions, not `PipelineLayoutCache` methods: the cache is in the entry
 * chunk, and only the WebGPU renderer's lazy tiers (visualizer/pipeline-tiers.ts)
 * need these.
 */
import type { MultiDeviceShaders } from '../../multi-device-shaders.js';
import type { PipelineLayoutCache } from '../pipeline-layout-cache.js';
import { TAA_FORMAT } from '../helpers.js';
import { fullscreenPipeline } from './scene-pipelines.js';

/**
 * Temporal AA resolve (passes/taa-resolve.wgsl) into a `TAA_FORMAT` target,
 * whatever format the scene is in.
 */
export function ensureTaaResolvePipeline(
  cache: PipelineLayoutCache,
  shaders: { bloomVertShader: string; taaResolveShader: string }
): Promise<GPURenderPipeline> {
  return fullscreenPipeline(cache, shaders.bloomVertShader, 'taa-resolve-pipeline', 'taaResolve',
    cache.shaderModule('taa-resolve', shaders.taaResolveShader), 'main', { format: TAA_FORMAT });
}

/**
 * SSAO / contact shadow / SSR into the scene colour, ahead of the TAA resolve
 * (passes/scene-shade.wgsl): the reflection adds, alpha scales what is there.
 */
export function ensureSceneShadePipeline(
  cache: PipelineLayoutCache,
  shaders: { bloomVertShader: string; sceneShadeShader: string }
): Promise<GPURenderPipeline> {
  return fullscreenPipeline(cache, shaders.bloomVertShader, 'sceneShade', 'sceneShade',
    cache.shaderModule('scene-shade', shaders.sceneShadeShader), 'main', {
      format: cache.sceneFormat,
      blend: {
        color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' }
      }
    });
}

/**
 * FXAA (passes/fxaa.wgsl) and the composite that feeds it. Both render to
 * `canvasFormat`: the image between them is display-encoded, so neither goes
 * through the canvas's `-srgb` view.
 */
export async function ensureFxaaPipelines(
  cache: PipelineLayoutCache,
  shaders: { bloomVertShader: string; bloomCompositeShader: string; fxaaShader: string }
): Promise<{ composite: GPURenderPipeline; fxaa: GPURenderPipeline }> {
  const target = { format: cache.colorTargets.canvasFormat };
  const [composite, fxaa] = await Promise.all([
    fullscreenPipeline(cache, shaders.bloomVertShader, 'bloomCompositeFxaa', 'bloomComposite',
      cache.shaderModule('bloom-composite', shaders.bloomCompositeShader), 'main', target),
    fullscreenPipeline(cache, shaders.bloomVertShader, 'fxaa', 'fxaa',
      cache.shaderModule('fxaa', shaders.fxaaShader), 'main', target)
  ]);
  return { composite, fxaa };
}

/**
 * Manual MSAA depth resolve (ADR-0005 WS2) — see passes/depth-resolve.wgsl.
 * Depth-only: no color targets, `depthCompare: 'always'` so every fragment of
 * the fullscreen triangle unconditionally writes its @builtin(frag_depth).
 */
export async function ensureDepthResolvePipeline(
  cache: PipelineLayoutCache,
  shaders: MultiDeviceShaders
): Promise<GPURenderPipeline> {
  const code = shaders.depthResolveShader;
  return cache.getOrCreatePipeline('depthResolve', () =>
    cache.device.createRenderPipelineAsync({
      label: 'depthResolvePipeline',
      layout: cache.getPipelineLayout('depthResolve'),
      vertex: {
        module: cache.shaderModule('depth-resolve', code),
        entryPoint: 'vsMain'
      },
      fragment: {
        module: cache.shaderModule('depth-resolve', code),
        entryPoint: 'fsMain',
        targets: []
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: cache.depthStencil(true, 'always')
    })
  );
}
