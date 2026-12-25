import type { MultiDeviceShaders } from '../../multi-device-shaders.js';
import type { PipelineLayoutCache } from '../pipeline-layout-cache.js';
import { VB_GRID, VB_POS_NORMAL_UV, ALPHA_BLEND, ADDITIVE_BLEND, ADDITIVE_SRC_ALPHA, MATERIAL_GBUFFER_NO_WRITE, hashString } from '../helpers.js';
import type { DevicePipelineOptions } from './device-pipelines.js';
import type { PipelineLayoutName } from '../types.js';

export async function ensureEnergyPipePipeline(
  cache: PipelineLayoutCache,
  shaders: MultiDeviceShaders,
  opts: DevicePipelineOptions = {}
): Promise<GPURenderPipeline> {
  const sampleCount = opts.sampleCount ?? 1;
  const suffix = sampleCount === 4 ? '_msaa4' : '';
  return cache.getOrCreatePipeline(`energyPipe${suffix}`, () =>
    cache.device.createRenderPipelineAsync({
      label: `energyPipePipeline${suffix}`,
      layout: cache.getPipelineLayout('energyPipe'),
      vertex: {
        module: cache.shaderModule('energy-pipe-vert', shaders.energyPipeVertShader),
        entryPoint: 'main',
        buffers: []
      },
      fragment: {
        module: cache.shaderModule('energy-pipe-frag', shaders.energyPipeFragShader),
        entryPoint: 'main',
        // No material G-buffer write — a masked target keeps this compatible with the
        // scene pass's second color attachment (ADR-0005 WS2 G-buffer).
        targets: [{ format: cache.sceneFormat, blend: ADDITIVE_SRC_ALPHA }, MATERIAL_GBUFFER_NO_WRITE]
      },
      primitive: { topology: 'triangle-strip' },
      depthStencil: cache.depthStencil(false, 'less'),
      multisample: { count: sampleCount }
    })
  );
}

export async function ensureEnergyPipeComputePipeline(
  cache: PipelineLayoutCache,
  shaders: MultiDeviceShaders
): Promise<GPUComputePipeline> {
  const code = shaders.energyPipeComputeShader;
  const key = `energyPipeCompute_${hashString(code)}`;
  let pipeline = cache.pipelines.get(key) as GPUComputePipeline | undefined;
  if (!pipeline) {
    pipeline = await cache.device.createComputePipelineAsync({
      label: 'energyPipeComputePipeline',
      layout: cache.getPipelineLayout('energyPipeCompute'),
      compute: {
        module: cache.shaderModule('energy-pipe-compute', code),
        entryPoint: 'main'
      }
    });
    cache.pipelines.set(key, pipeline);
  }
  if (!cache.pipelines.has('energyPipeCompute')) {
    cache.pipelines.set('energyPipeCompute', pipeline);
  }
  return cache.pipelines.get('energyPipeCompute') as GPUComputePipeline;
}

export async function ensureOverviewCullPipeline(
  cache: PipelineLayoutCache,
  shaders: MultiDeviceShaders
): Promise<GPUComputePipeline> {
  const code = shaders.overviewCullComputeShader;
  return cache.getOrCreatePipeline(`overviewCull_${hashString(code)}`, () =>
    cache.device.createComputePipelineAsync({
      label: 'overviewCullPipeline',
      layout: cache.getPipelineLayout('overviewCull'),
      compute: {
        module: cache.shaderModule('overview-cull-compute', code),
        entryPoint: 'main'
      }
    })
  );
}

export async function ensureSkyPipeline(
  cache: PipelineLayoutCache,
  shaders: MultiDeviceShaders,
  opts: DevicePipelineOptions = {}
): Promise<GPURenderPipeline> {
  const sampleCount = opts.sampleCount ?? 1;
  const suffix = sampleCount === 4 ? '_msaa4' : '';
  return cache.getOrCreatePipeline(`sky${suffix}`, () =>
    cache.device.createRenderPipelineAsync({
      label: `skyPipeline${suffix}`,
      layout: cache.getPipelineLayout('sky'),
      vertex: {
        module: cache.shaderModule('sky-vert', shaders.skyVertShader),
        entryPoint: 'main'
      },
      fragment: {
        module: cache.shaderModule('sky-frag', shaders.skyFragShader),
        entryPoint: 'main',
        // No material G-buffer write — a masked target keeps this compatible with the
        // scene pass's second color attachment (ADR-0005 WS2 G-buffer).
        targets: [{ format: cache.sceneFormat }, MATERIAL_GBUFFER_NO_WRITE]
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: cache.depthStencil(false, 'always'),
      multisample: { count: sampleCount }
    })
  );
}

export async function ensureGridPipeline(
  cache: PipelineLayoutCache,
  shaders: MultiDeviceShaders,
  opts: DevicePipelineOptions = {}
): Promise<GPURenderPipeline> {
  const sampleCount = opts.sampleCount ?? 1;
  const suffix = sampleCount === 4 ? '_msaa4' : '';
  return cache.getOrCreatePipeline(`grid${suffix}`, () =>
    cache.device.createRenderPipelineAsync({
      label: `gridPipeline${suffix}`,
      layout: cache.getPipelineLayout('grid'),
      vertex: {
        module: cache.shaderModule('grid-vert', shaders.gridVertShader),
        entryPoint: 'main',
        buffers: [VB_GRID]
      },
      fragment: {
        module: cache.shaderModule('grid-frag', shaders.gridFragShader),
        entryPoint: 'main',
        // No material G-buffer write — a masked target keeps this compatible with the
        // scene pass's second color attachment (ADR-0005 WS2 G-buffer).
        targets: [{ format: cache.sceneFormat, blend: ALPHA_BLEND }, MATERIAL_GBUFFER_NO_WRITE]
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: cache.depthStencil(false, 'less'),
      multisample: { count: sampleCount }
    })
  );
}

export async function ensureAnomalyWallPipeline(
  cache: PipelineLayoutCache,
  shaders: MultiDeviceShaders,
  opts: DevicePipelineOptions = {}
): Promise<GPURenderPipeline> {
  const code = shaders.anomalyWallsShader;
  const sampleCount = opts.sampleCount ?? 1;
  const suffix = sampleCount === 4 ? '_msaa4' : '';
  return cache.getOrCreatePipeline(`anomalyWall${suffix}`, () =>
    cache.device.createRenderPipelineAsync({
      label: `anomalyWallPipeline${suffix}`,
      layout: cache.getPipelineLayout('anomalyWall'),
      vertex: {
        module: cache.shaderModule('anomaly-walls', code),
        entryPoint: 'vsMain',
        buffers: [VB_POS_NORMAL_UV]
      },
      fragment: {
        module: cache.shaderModule('anomaly-walls', code),
        entryPoint: 'fsMain',
        // No material G-buffer write — a masked target keeps this compatible with the
        // scene pass's second color attachment (ADR-0005 WS2 G-buffer).
        targets: [{ format: cache.sceneFormat, blend: ALPHA_BLEND }, MATERIAL_GBUFFER_NO_WRITE]
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: cache.depthStencil(false, 'less'),
      multisample: { count: sampleCount }
    })
  );
}

/** A post pass: the shared full-screen triangle and one fragment entry point. */
export function fullscreenPipeline(
  cache: PipelineLayoutCache,
  vertCode: string,
  key: string,
  layout: PipelineLayoutName,
  module: GPUShaderModule,
  entryPoint: string,
  target: GPUColorTargetState
): Promise<GPURenderPipeline> {
  return cache.getOrCreatePipeline(key, () =>
    cache.device.createRenderPipelineAsync({
      label: key,
      layout: cache.getPipelineLayout(layout),
      vertex: { module: cache.shaderModule('bloom-vert', vertCode), entryPoint: 'main' },
      fragment: { module, entryPoint, targets: [target] },
      primitive: { topology: 'triangle-list' }
    })
  );
}

/**
 * Bloom post stack. The composite renders into the canvas view
 * (`cache.outputFormat`: `-srgb` on the linear SDR path, `rgba16float` with
 * `?hdr=1`); every other bloom pass renders into `cache.bloomFormat`.
 *
 * Which intermediate passes exist depends on the colour mode:
 *   linear  prefilter → downsample × N → upsample × N (mip chain, #223)
 *   legacy  extract → blur X → blur Y (full resolution, pre-#223)
 */
export async function ensureBloomPipelines(
  cache: PipelineLayoutCache,
  shaders: MultiDeviceShaders
): Promise<void> {
  const bloomFmt = cache.bloomFormat;
  const fullscreen = (
    key: string,
    layout: 'bloomExtract' | 'bloomBlur' | 'bloomMip' | 'bloomComposite',
    module: GPUShaderModule,
    entryPoint: string,
    target: GPUColorTargetState
  ) => fullscreenPipeline(cache, shaders.bloomVertShader, key, layout, module, entryPoint, target);

  if (cache.colorTargets.mode === 'legacy') {
    const extract = cache.shaderModule('bloom-extract', shaders.bloomExtractShader);
    const blur = cache.shaderModule('bloom-blur', shaders.bloomBlurShader);
    await fullscreen('bloomExtract', 'bloomExtract', extract, 'main', { format: bloomFmt });
    await fullscreen('bloomBlur', 'bloomBlur', blur, 'main', { format: bloomFmt });
  } else {
    const down = cache.shaderModule('bloom-downsample', shaders.bloomDownsampleShader);
    const up = cache.shaderModule('bloom-upsample', shaders.bloomUpsampleShader);
    await fullscreen('bloomPrefilter', 'bloomMip', down, 'prefilter', { format: bloomFmt });
    await fullscreen('bloomDownsample', 'bloomMip', down, 'downsample', { format: bloomFmt });
    // Additive onto the mip's own downsample — see passes/bloom-upsample.wgsl.
    await fullscreen('bloomUpsample', 'bloomMip', up, 'main', { format: bloomFmt, blend: ADDITIVE_BLEND });
  }

  const composite = cache.shaderModule('bloom-composite', shaders.bloomCompositeShader);
  await fullscreen('bloomComposite', 'bloomComposite', composite, 'main', { format: cache.outputFormat });
}

/**
 * IBL GGX prefilter compute pipeline (ADR-0005 WS2). One pipeline drives every
 * array layer; the destination layer comes from the uniform block, not a
 * pipeline variant.
 */
export async function ensureIblPrefilterPipeline(
  cache: PipelineLayoutCache,
  code: string
): Promise<GPUComputePipeline> {
  return cache.getOrCreatePipeline(`iblPrefilter_${hashString(code)}`, async () => {
    const module = cache.shaderModule('ibl-prefilter-compute-module', code);
    const p = await cache.device.createComputePipelineAsync({
      label: 'ibl-prefilter-compute-pipeline',
      layout: cache.getPipelineLayout('iblPrefilter'),
      compute: { module, entryPoint: 'main' }
    });
    cache.pipelines.set('iblPrefilter', p);
    return p;
  });
}

export async function ensureSsrPipeline(
  cache: PipelineLayoutCache,
  code: string
): Promise<GPUComputePipeline> {
  return cache.getOrCreatePipeline(`ssrCompute_${hashString(code)}`, async () => {
    const module = cache.shaderModule('ssr-compute-module', code);
    const p = await cache.device.createComputePipelineAsync({
      label: 'ssr-compute-pipeline',
      layout: cache.getPipelineLayout('ssr'),
      compute: { module, entryPoint: 'main' }
    });
    cache.pipelines.set('ssr', p);
    return p;
  });
}
