// Pass bodies for the WebGPU frame graph (#225 PR2): compute, shadow, scene,
// depth resolve, scene shade, bloom, composite, FXAA, history copy. Moved out of render-encode.ts,
// which is now the pass list (reads / writes / gates) that orders these.
// Each body records exactly the GPU work the hand-ordered encoder did; the
// gating that used to sit around them lives in render-encode.ts frameContext().
import { WebGPUManager } from '../webgpu-manager';
import { MAX_ROLLERS } from '../seg-layout';
import { packPostUniforms, POST_UNIFORM_FLOATS } from '../seg-lighting-presets';
import { writeQueueBuffer } from '../gpu-buffer-write';
import { postOutputTransfer } from '../webgpu-init/color-pipeline';
import type { PassResources } from './frame-graph';
import type { FrameCtx, RenderDevice } from './render-encode';
import type { MultiDeviceVisualizer } from '../multi-device-visualizer.js';

type Host = MultiDeviceVisualizer;

const CLEAR_BLACK: GPUColor = { r: 0, g: 0, b: 0, a: 1 };

/**
 * G-buffer clear: metallic = 0, roughness = 1 ("non-metal, fully rough"), so
 * every pipeline that masks its second target (MATERIAL_GBUFFER_NO_WRITE —
 * all but seg-enhanced / roller) reads back as non-reflective.
 */
const GBUFFER_CLEAR: GPUColor = { r: 0.0, g: 1.0, b: 0.0, a: 0.0 };

function smoothstep(edge0: number, edge1: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Particle / roller / flux / FDTD / energy-pipe compute, plus the overview cull. */
export function encodeCompute(host: Host, encoder: GPUCommandEncoder, ctx: FrameCtx, res: PassResources): void {
  const { profiler, isDeviceVisible } = ctx;
  const pass = encoder.beginComputePass({ label: 'particle-compute', timestampWrites: res.timestamps('both') });

  // Overview frustum cull → draw-indirect. Runs first: the scene pass draws
  // from the args this dispatch writes.
  if (ctx.cullActive) ctx.cull!.dispatch(pass);

  // SEG roller kinematics + RK4 flux line tracing, before the scene reads them.
  const segDevice = host.devices['seg'] as RenderDevice | undefined;
  if (segDevice && isDeviceVisible(segDevice)) {
    if (segDevice.rollerComputePipeline && segDevice.rollerComputeBindGroup) {
      pass.setPipeline(segDevice.rollerComputePipeline);
      pass.setBindGroup(0, segDevice.rollerComputeBindGroup);
      pass.dispatchWorkgroups(Math.ceil(MAX_ROLLERS / 64));
    }
    // One thread per flux line (up to 168).
    // The volume tracer replaces it in focus (ADR-0017); it stays the overview / low-tier line source.
    if (segDevice.fluxTracerPipeline && segDevice.fluxTracerBindGroup && profiler.qualityLevel > 0.32
        && host.fieldVolumeLinesOwner !== 'seg') {
      pass.setPipeline(segDevice.fluxTracerPipeline);
      pass.setBindGroup(0, segDevice.fluxTracerBindGroup);
      pass.dispatchWorkgroups(Math.ceil((host.segLayout?.totalFluxLines ?? 168) / 64));
    }
  }

  const xfmr = host.devices['transformer'] as RenderDevice | undefined;
  if (xfmr && isDeviceVisible(xfmr) && xfmr.transformerFluxPipeline && xfmr.transformerFluxBindGroup
      && profiler.qualityLevel > 0.28 && host.fieldVolumeLinesOwner !== 'transformer') {
    pass.setPipeline(xfmr.transformerFluxPipeline);
    pass.setBindGroup(0, xfmr.transformerFluxBindGroup);
    pass.dispatchWorkgroups(Math.ceil((xfmr.transformerFluxLineCount || 24) / 64));
  }

  ctx.fdtdSlice?.dispatch(pass);

  for (const device of Object.values(host.devices) as RenderDevice[]) {
    if (!isDeviceVisible(device) || !device.computePipeline || !device.computeBindGroup) continue;
    // The liquid solver draws this bench's particles this frame (ADR-0022).
    if (host.liquidOwner === device.id) continue;
    pass.setPipeline(device.computePipeline);
    pass.setBindGroup(0, device.computeBindGroup);
    pass.dispatchWorkgroups(Math.ceil((device.scaledParticleCount || device.particleCount) / 64));
  }

  if (ctx.overview && host.energyPipeComputePipeline) {
    for (const pipe of host.energyPipes) pipe.dispatchCompute(pass);
  }
  pass.end();
}

/**
 * Key-light shadow map (#225 §4): the focused bench's opaque casters —
 * rollers, plates / core, frame, stator rings, CAD props (incl. the Thomson
 * ring's mesh) — depth-only into the 2048² map. Not particles, lines or
 * glow. Caster pipelines are the scene's vertex shaders with no fragment
 * stage; the shadow frame group puts the light's matrix in `Uniforms.viewProj`.
 */
export function encodeShadow(host: Host, encoder: GPUCommandEncoder, ctx: FrameCtx, res: PassResources): boolean {
  const shadow = host.shadowMap;
  const device = ctx.shadowDevice;
  const frame = host.frameBindings?.shadowGroup();
  // The light matrix is uploaded after the graph runs (render-encode.ts) —
  // still before the submit, so this pass's draws see it.
  if (!shadow?.attachmentView || !device || !frame || !ctx.shadowFit) return false;

  const pass = encoder.beginRenderPass({
    label: 'shadow-map',
    colorAttachments: [],
    depthStencilAttachment: {
      view: shadow.attachmentView,
      depthClearValue: 1.0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store'
    },
    timestampWrites: res.timestamps('both')
  });
  pass.setBindGroup(0, frame);
  device.pipelineManager?.applyPassVariant?.('shadow');
  try {
    device.renderShadowCasters(pass);
  } finally {
    // The scene pass re-selects 1× / 4× anyway; never leave a bench on casters.
    device.pipelineManager?.applyPassVariant?.('base');
  }
  pass.end();
  return true;
}

/** Sky, grid, devices, FDTD panel, anomaly walls, energy pipes — 1× or 4× MSAA. */
export function encodeScene(host: Host, encoder: GPUCommandEncoder, ctx: FrameCtx, res: PassResources): void {
  const { profiler, isDeviceVisible } = ctx;
  const msaa = ctx.msaa;

  // Swap every scene/device pipeline to its MSAA-4x variant (or back) — a
  // reference reassignment; both variants were built at init.
  if (host.skyPipelineBase) host.skyPipeline = msaa ? (host.skyPipelineMsaa4 || host.skyPipelineBase) : host.skyPipelineBase;
  if (host.gridPipelineBase) host.gridPipeline = msaa ? (host.gridPipelineMsaa4 || host.gridPipelineBase) : host.gridPipelineBase;
  if (host.anomalyWallPipelineBase) host.anomalyWallPipeline = msaa ? (host.anomalyWallPipelineMsaa4 || host.anomalyWallPipelineBase) : host.anomalyWallPipelineBase;
  if (host.energyPipePipelineBase) host.energyPipePipeline = msaa ? (host.energyPipePipelineMsaa4 || host.energyPipePipelineBase) : host.energyPipePipelineBase;
  for (const device of Object.values(host.devices) as RenderDevice[]) {
    device.pipelineManager?.applyMsaaState?.(msaa);
  }

  const sceneView = host.bloomSceneTexture!.createView({ label: 'scene-color' });
  const gbufferView = host.materialGBufferView;
  // MSAA: colour and G-buffer resolve into the single-sample targets via
  // `resolveTarget`; the multisampled copies are discarded (and may be
  // TRANSIENT_ATTACHMENT — post-targets.ts). Bloom / SSR never know.
  const colorAttachments: GPURenderPassColorAttachment[] = [msaa
    ? { view: host.sceneMsaaView!, resolveTarget: sceneView, clearValue: CLEAR_BLACK, loadOp: 'clear', storeOp: 'discard' }
    : { view: sceneView, clearValue: CLEAR_BLACK, loadOp: 'clear', storeOp: 'store' }];
  if (gbufferView) {
    colorAttachments.push(msaa
      ? { view: host.materialGBufferMsaaView!, resolveTarget: gbufferView, clearValue: GBUFFER_CLEAR, loadOp: 'clear', storeOp: 'discard' }
      : { view: gbufferView, clearValue: GBUFFER_CLEAR, loadOp: 'clear', storeOp: 'store' });
  }

  const pass = encoder.beginRenderPass({
    label: msaa ? 'scene-msaa4' : 'scene',
    colorAttachments,
    depthStencilAttachment: WebGPUManager.depthStencilAttachment(
      msaa ? host.depthMsaaAttachmentView! : host.depthAttachmentView!,
      { format: host.depthFormat }
    ),
    timestampWrites: res.timestamps('both')
  });

  // The frame group (camera, lighting, materials, IBL, shadow map) is bound
  // once for the whole pass; every draw below only sets its @group(1).
  const frame = host.frameBindings?.sceneGroup();
  if (!frame) {
    pass.end();
    return;
  }
  pass.setBindGroup(0, frame);
  const bundles = host.staticBundles;
  if (bundles) bundles.shape = { msaa, gbuffer: !!gbufferView };

  // Sky first (fullscreen, before all geometry), then the grid — one bundle.
  const sky = host.skyPipeline, grid = host.gridPipeline;
  const drawEnv = (enc: GPURenderPassEncoder | GPURenderBundleEncoder) => {
    if (sky && host.skyBindGroup) {
      enc.setPipeline(sky);
      enc.setBindGroup(1, host.skyBindGroup);
      enc.draw(3);
    }
    if (grid && host.gridVertexBuffer) {
      enc.setPipeline(grid);
      enc.setVertexBuffer(0, host.gridVertexBuffer);
      enc.draw(6);
    }
  };
  if (!bundles?.replay(pass, 'env', [sky, grid, host.skyBindGroup, host.gridVertexBuffer], drawEnv)) {
    drawEnv(pass);
  }

  const quality = profiler.qualityLevel;
  for (const device of Object.values(host.devices) as RenderDevice[]) {
    if (!isDeviceVisible(device)) continue;
    // Skip expensive VFX at low quality — keep core meshes visible.
    const skipEffects = quality < 0.5;
    profiler.measureDevice(`render:${device.id}`, () => {
      device.render(pass, skipEffects);
    });
  }

  // Transparent panel: after the opaque device meshes it is depth-tested against.
  ctx.fdtdSlice?.draw(pass, msaa);
  ctx.mhdSlice?.draw(pass, msaa);

  // Field-volume lines and particle trails for the focused bench (ADR-0017).
  const field = ctx.fieldVolume;
  const fieldDevice = field ? (host.devices[host.currentView] as RenderDevice | undefined) : undefined;
  if (field && fieldDevice) field.drawLines(pass, msaa, fieldDevice);

  // Roschin–Godin magnetic wall shells overlay the SEG — unless the computed
  // |B| shells are on, which replace them.
  const segDevice = host.devices['seg'] as RenderDevice | undefined;
  if (segDevice && isDeviceVisible(segDevice) && !host.fieldIsoActive) host.renderAnomalyWalls(pass, segDevice);

  // Isosurfaces and the slice plane last: transparent, depth-tested, no depth write.
  field?.drawOverlays(pass, msaa);

  if (ctx.overview && host.energyPipePipeline && quality > 0.35) {
    for (const pipe of host.energyPipes) pipe.render(pass, host.energyPipePipeline);
  }
  if (bundles) bundles.shape = null;
  pass.end();
}

/**
 * Manual MSAA depth resolve (ADR-0005 WS2) — WebGPU has no depth
 * resolveTarget. See passes/depth-resolve.wgsl.
 */
export function encodeDepthResolve(host: Host, encoder: GPUCommandEncoder, res: PassResources): boolean {
  if (!host.depthResolvePipeline || !host._depthResolveBindGroup || !host.depthResolvedAttachmentView) return false;
  const pass = encoder.beginRenderPass({
    label: 'depth-resolve',
    colorAttachments: [],
    depthStencilAttachment: WebGPUManager.depthStencilAttachment(host.depthResolvedAttachmentView, {
      format: host.depthFormat
    }),
    timestampWrites: res.timestamps('both')
  });
  pass.setPipeline(host.depthResolvePipeline);
  pass.setBindGroup(0, host._depthResolveBindGroup);
  pass.draw(3);
  pass.end();
  return true;
}

/**
 * SSAO, contact shadow and SSR drawn over the scene colour (blended in place,
 * so no copy) on TAA frames. The composite skips them when this ran.
 */
export function encodeSceneShade(host: Host, encoder: GPUCommandEncoder, ctx: FrameCtx, res: PassResources): boolean {
  const bindGroup = ctx.msaa ? host.sceneShadeBindGroupResolved : host.sceneShadeBindGroup;
  if (!host.sceneShadePipeline || !bindGroup || !host.bloomSceneTexture) return false;
  const pass = encoder.beginRenderPass({
    label: 'scene-shade',
    colorAttachments: [{ view: host.bloomSceneTexture.createView({ label: 'scene-color' }), loadOp: 'load', storeOp: 'store' }],
    timestampWrites: res.timestamps('both')
  });
  pass.setPipeline(host.sceneShadePipeline);
  pass.setBindGroup(0, bindGroup);
  pass.draw(3);
  pass.end();
  return true;
}

/** Bloom: half-res mip chain (linear) or full-res extract → blurX → blurY (`?color=legacy`). */
export function encodeBloom(host: Host, encoder: GPUCommandEncoder, ctx: FrameCtx, res: PassResources): boolean {
  if (ctx.bloom === 'chain') {
    return host.bloomChain!.encode(encoder, host.bloomChainPipelines!, ctx.taa, res);
  }
  const temp = host.bloomTempTexture!;
  const blur = host.bloomBlurTexture!;
  const extract = ctx.taa ? (host.bloomExtractBindGroupTaa || host.bloomExtractBindGroup) : host.bloomExtractBindGroup;
  if (!extract || !host.bloomBlurXBindGroup || !host.bloomBlurYBindGroup) return false;
  const steps: Array<[string, GPUTexture, GPURenderPipeline, GPUBindGroup, 'begin' | 'end' | null]> = [
    ['bloom-extract', temp, host.bloomExtractPipeline!, extract, 'begin'],
    ['bloom-blur-x', blur, host.bloomBlurPipeline!, host.bloomBlurXBindGroup, null],
    ['bloom-blur-y', temp, host.bloomBlurPipeline!, host.bloomBlurYBindGroup, 'end']
  ];
  for (const [label, target, pipeline, bindGroup, edge] of steps) {
    const pass = encoder.beginRenderPass({
      label,
      colorAttachments: [{ view: target.createView({ label: target.label }), clearValue: CLEAR_BLACK, loadOp: 'clear', storeOp: 'store' }],
      timestampWrites: edge ? res.timestamps(edge) : undefined
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
  }
  return true;
}

/** BloomParams staging for uploadPostParams (once per frame; writeBuffer copies). */
const postUniformScratch = new Float32Array(POST_UNIFORM_FLOATS);

/** Post uniforms (exposure, bloom, gates) for this frame — read by scene shade, bloom and composite. */
export function uploadPostParams(host: Host, ctx: FrameCtx): void {
  if (!host.bloomParamsBuffer) return;
  const colorTargets = host.pipelineCache!.colorTargets;
  const speedMult = host.simRateController.speedMult;
  const speedEnergy = Math.min(1.0, speedMult / 20.0);
  const coronaBoost = (host.corona || 0) * 0.4;
  const energy = Math.min(1.0, Math.max(speedEnergy, host.globalEnergyLevel) + coronaBoost);
  const preset = {
    ...host.postPreset,
    post: {
      ...host.postPreset.post,
      exposure: host.postExposure ?? host.postPreset.post.exposure,
      bloomStrength: host.postBloomStrength ?? host.postPreset.post.bloomStrength
    }
  };
  writeQueueBuffer(host.device, host.bloomParamsBuffer, packPostUniforms({
    width: host.canvas.width || 1,
    height: host.canvas.height || 1,
    preset,
    energy,
    speedMult,
    // Read here, after the graph settled lifetimes: a history allocated this
    // frame is not valid yet, so it must not be blended.
    motionBlur: motionBlurAmount(host),
    qualityGates: ctx.postGates,
    ssrEnabled: ctx.ssr,
    outputLinearHdr: colorTargets.hdrOutput,
    bloomChainLevels: host.bloomChain?.levels ?? 0,
    outputTransfer: postOutputTransfer(colorTargets, ctx.fxaa),
    preShaded: ctx.shade,
    out: postUniformScratch
  }));
}

/** Speed-driven motion-blur mix (0 below 7× sim speed), before the history check. */
export function speedMotionBlur(host: Host): number {
  return smoothstep(7.0, 20.0, host.simRateController.speedMult) * 0.12;
}

/** Motion-blur mix for this frame: 0 until a real history frame exists. */
export function motionBlurAmount(host: Host): number {
  return host._historyValid ? speedMotionBlur(host) : 0;
}

/** Scene + bloom → canvas with tonemap / post FX. */
export function encodeComposite(host: Host, encoder: GPUCommandEncoder, ctx: FrameCtx, res: PassResources): boolean {
  // Two independent axes, so four variants, most specific first:
  //   msaa → depthResolved for the contact-shadow term (plain depth unwritten)
  //   taa  → the TAA resolve target instead of the raw scene
  // Each falls back towards the plain bind group, which is always built.
  const bindGroup =
    (ctx.msaa && ctx.taa ? host.bloomCompositeBindGroupResolvedTaa : null)
    ?? (ctx.taa ? host.bloomCompositeBindGroupTaa : null)
    ?? (ctx.msaa ? host.bloomCompositeBindGroupResolved : null)
    ?? host.bloomCompositeBindGroup;
  if (!bindGroup) return false;

  // queue.writeBuffer lands before this frame's submit, so the bloom passes
  // already encoded above read these values too.
  uploadPostParams(host, ctx);
  const colorTargets = host.pipelineCache!.colorTargets;
  // The view format does the sRGB encode on the linear SDR path (`-srgb`);
  // legacy and the HDR float canvas use the texture's own. Ahead of FXAA the
  // shader encodes instead, into the texture FXAA reads.
  const view = ctx.fxaa
    ? host.fxaaSourceView!
    : ctx.gpuContext.getCurrentTexture().createView({ label: 'canvas-output', format: colorTargets.outputFormat });
  const pass = encoder.beginRenderPass({
    label: 'composite',
    colorAttachments: [{ view, clearValue: CLEAR_BLACK, loadOp: 'clear', storeOp: 'store' }],
    timestampWrites: res.timestamps('both')
  });
  pass.setPipeline(ctx.fxaa ? host.bloomCompositeFxaaPipeline! : host.bloomCompositePipeline!);
  pass.setBindGroup(0, bindGroup);
  pass.draw(3);
  pass.end();
  return true;
}

/** Composited, display-encoded image → canvas, edges smoothed (passes/fxaa.wgsl). */
export function encodeFxaa(host: Host, encoder: GPUCommandEncoder, ctx: FrameCtx, res: PassResources): boolean {
  if (!host.fxaaPipeline || !host.fxaaBindGroup) return false;
  const pass = encoder.beginRenderPass({
    label: 'fxaa',
    colorAttachments: [{
      // Already encoded: the canvas's own format, not its `-srgb` view.
      view: ctx.gpuContext.getCurrentTexture().createView({
        label: 'canvas-output', format: host.pipelineCache!.colorTargets.canvasFormat
      }),
      clearValue: CLEAR_BLACK,
      loadOp: 'clear', storeOp: 'store'
    }],
    timestampWrites: res.timestamps('both')
  });
  pass.setPipeline(host.fxaaPipeline);
  pass.setBindGroup(0, host.fxaaBindGroup);
  pass.draw(3);
  pass.end();
  return true;
}

/**
 * History for the next frame. After the composite, so prevSceneTexture holds a
 * *previous* frame when motion blur reads it. With TAA the history is the
 * resolved frame, so the blend accumulates instead of reaching back one frame.
 */
export function encodeHistoryCopy(host: Host, encoder: GPUCommandEncoder, ctx: FrameCtx): boolean {
  const source = ctx.taa ? host.taaResolveTexture : host.bloomSceneTexture;
  // The formats differ on a frame whose TAA pass bailed: nothing to copy into.
  if (!source || source.format !== host.prevSceneTexture?.format) return false;
  encoder.copyTextureToTexture(
    { texture: source },
    { texture: host.prevSceneTexture },
    [host.canvas.width || 1, host.canvas.height || 1, 1]
  );
  host._historyValid = true;
  if (ctx.taa) host._taaHistoryValid = true;
  return true;
}
