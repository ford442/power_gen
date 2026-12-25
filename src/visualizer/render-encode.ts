// The WebGPU frame as a pass list (#225 PR2). Each pass declares what it
// reads and writes and when it is enabled; frame-graph.ts checks the order,
// allocates / releases the lazy post targets (post-targets.ts) and hands out
// per-pass timestamps. Pass bodies live in render-passes.ts, except TAA and
// SSR, whose parameter uploads stay here next to their gates.
//
//   compute → shadow → scene (1× | 4× MSAA) → depth-resolve → ssr
//           → scene-shade → taa → bloom → composite → fxaa → history
//
// A frame has TAA (scene-shade + taa) or FXAA, never both.
//
// Pipelines a gate needs beyond the boot set (MSAA, SSR, TAA, FXAA, shadow casters)
// compile the first frame the gate would open (pipeline-tiers.ts); until they
// land the gate stays shut. WebGL2 does not use the graph (ADR-0001).
import { getPostQualityGates } from '../post-processing-config';
import { writeQueueBuffer } from '../gpu-buffer-write';
import { SSR_PARAMS_BYTES, TAA_PARAMS_BYTES } from './scene-setup.js';
import { TAA_FORMAT } from '../pipeline-layout-cache';
import { jitterViewProj, TAA_HISTORY_WEIGHT, TAA_JITTER_FRAMES, TAA_JITTER_SEQUENCE } from './taa-jitter';
import { FrameGraph, type FrameGraphReport } from './frame-graph';
import {
  encodeBloom,
  encodeComposite,
  encodeCompute,
  encodeDepthResolve,
  encodeFxaa,
  encodeHistoryCopy,
  encodeScene,
  encodeSceneShade,
  encodeShadow,
  speedMotionBlur
} from './render-passes';
import { SHADOW_MAP_SIZE, SHADOW_MAP_SIZE_ULTRA, type ShadowFit } from './shadow-map';
import type { FieldVolumePass } from './field-volume-pass';
import { fieldVolumeLifetime } from './field-volume-drive';
import { fluidSurfaceLifetime, heronLiquidLifetime, type HeronLiquidPass } from './heron-liquid-pass';
import { kelvinLiquidLifetime, type KelvinLiquidPass } from './kelvin-liquid-pass';
import { mhdSliceLifetime, type MhdSlicePass } from './mhd-slice-pass';
import type { MultiDeviceVisualizer } from '../multi-device-visualizer.js';
import type { DeviceInstance } from '../device-instance.js';
import type { PerformanceProfiler } from '../performance-profiler';

type Host = MultiDeviceVisualizer;

/** DeviceInstance plus optional plugin layout flags used by cull / budgets. */
export type RenderDevice = DeviceInstance & {
  config: DeviceInstance['config'] & { cullRadius?: number; plugin?: boolean };
};

/**
 * Frames a lazy target may go unused before it is destroyed. Long enough that
 * the auto-quality controller nudging a tier back and forth, or a quick
 * focus → overview → focus, does not reallocate; short enough that leaving
 * the showroom view frees the MSAA set within a couple of seconds.
 */
export const POST_TARGET_RELEASE_FRAMES = 120;

// Parameter uploads reuse one array each: the render loop allocates no
// Float32Array per frame or per draw (#225 §3 acceptance).
const wallParams = new Float32Array(6);
const taaParams = new Float32Array(TAA_PARAMS_BYTES / 4);
const ssrParams = new Float32Array(SSR_PARAMS_BYTES / 4);
const jitteredViewProj = new Float32Array(16);

/** Per-frame inputs and gates. Passes may clear a gate when they bail. */
export interface FrameCtx {
  profiler: PerformanceProfiler;
  globalUniforms: GPUBuffer;
  gpuContext: GPUCanvasContext;
  cull: Host['overviewCull'];
  cullActive: boolean;
  isDeviceVisible: (device: RenderDevice) => boolean;
  fdtdSlice: ReturnType<Host['updateFdtdSlice']>;
  /** Field volume pass when its gate is open this frame (ADR-0017). */
  fieldVolume: FieldVolumePass | null;
  /** Heron's liquid when its gate is open this frame (ADR-0022). */
  heronLiquid: HeronLiquidPass | null;
  kelvinLiquid: KelvinLiquidPass | null;
  mhdSlice: MhdSlicePass | null;
  overview: boolean;
  postGates: ReturnType<typeof getPostQualityGates>;
  /** 4× MSAA scene: `high` tier + focus with TAA switched off (`?taa=0`). */
  msaa: boolean;
  /** Key-light shadow map: `high` tier + focus; the focused bench and its fit. */
  shadow: boolean;
  shadowDevice: RenderDevice | null;
  shadowFit: ShadowFit | null;
  taa: boolean;
  /** SSAO, contact shadow and SSR go into the scene ahead of TAA, not in the composite. */
  shade: boolean;
  /** The composite writes `fxaaSource` and FXAA the canvas: a frame without TAA. */
  fxaa: boolean;
  ssr: boolean;
  /** Which bloom encode runs, or null when gated off (the composite still tonemaps). */
  bloom: 'chain' | 'legacy' | null;
  composite: boolean;
  /** Motion blur is on this frame (gate and sim speed); the composite reads history. */
  motionBlur: boolean;
  /** Copy this frame into the history (TAA or motion blur needs it next frame). */
  history: boolean;
  /** Single-sample depth downstream passes read this frame. */
  depth: 'depth' | 'depthResolved';
}

/** Evaluate every gate once, before any pass encodes. */
function frameContext(
  host: Host,
  base: Pick<FrameCtx, 'profiler' | 'globalUniforms' | 'gpuContext' | 'cull' | 'cullActive'
    | 'isDeviceVisible' | 'fdtdSlice' | 'fieldVolume' | 'heronLiquid' | 'kelvinLiquid' | 'mhdSlice'>
): FrameCtx {
  const { profiler } = base;
  const overview = host.isOverviewMode();
  // Auto-quality post gates (ADR-0005) — critical skips bloom extract/blur.
  const postGates = getPostQualityGates(profiler.postQualityTier || 'high');
  host._postQualityGates = postGates;

  const tiers = host.pipelineTiers!;
  // MSAA stands in for TAA at `high` + focus when `?taa=0` forces that off.
  // Under jittered TAA it bought nothing: four coverage samples a frame against
  // sixteen over a cycle, for ≈87 MB at 1080p and a second set of pipelines
  // (docs/LIGHTING_RIG.md → Anti-aliasing).
  const taaWanted = !!postGates.taa && host.taaEnabled !== false;
  const topTier = profiler.qualityTier === 'high' || profiler.qualityTier === 'ultra';
  const msaa = topTier && !overview && !taaWanted && !!host.bloomSceneTexture
    && tiers.ready('msaa') && !!host.depthResolvePipeline;

  // Key-light shadow (#225 §4): `high` tier and up, focus view; `ultra` doubles the map.
  host.shadowMap?.setSize(profiler.qualityTier === 'ultra' ? SHADOW_MAP_SIZE_ULTRA : SHADOW_MAP_SIZE);
  // Overview never encodes the pass (nor compiles its pipelines).
  const focused = overview ? null : (host.devices[host.currentView] as RenderDevice | undefined) ?? null;
  const shadow = topTier && !!focused && !!host.shadowMap
    && base.isDeviceVisible(focused) && tiers.ready('shadow');
  const shadowFit = shadow ? host.shadowMap!.fitFor(focused!) : null;

  // TAA: high/ultra tier, focus only, `?taa=0` forces it off. Reprojects with
  // the camera's own matrices (no velocity buffer — see passes/taa-resolve.wgsl).
  const taa = !!postGates.taa && !overview && host.taaEnabled !== false
    && !!host.taaParamsBuffer && !!host.cameraController
    && !!host.bloomSceneTexture && !!host.bloomSampler && !!host.depthSampleView
    && tiers.ready('taa') && !!host.taaPipeline;
  if (!taa) {
    // Whatever is in the history belongs to a frame the next TAA frame cannot
    // trust, so make the first frame back a reset.
    host._taaHistoryValid = false;
    host._taaPrevViewProj = null;
  }
  // Move the scene by a different fraction of a pixel every TAA frame, so the
  // history collects new sample positions. The camera's own matrix is untouched:
  // reprojection, culling, picking, annotations and the shadow fit read that.
  if (taa) {
    const j = ((host._taaJitterFrame ?? -1) + 1) % TAA_JITTER_FRAMES;
    host._taaJitterFrame = j;
    host.rasterViewProj = jitterViewProj(
      host.cameraController!.getViewProjMatrix(),
      TAA_JITTER_SEQUENCE[j * 2], TAA_JITTER_SEQUENCE[j * 2 + 1],
      host.canvas.width, host.canvas.height, jitteredViewProj
    );
  } else {
    host.rasterViewProj = null;
  }

  // SSR: high/ultra tier; `?ssr=0` forces it off.
  const ssr = host.ssrEnabled !== false && postGates.ssr > 0
    && !!host.ssrParamsBuffer && !!host.materialGBufferView
    && !!host.bloomSceneTexture && !!host.bloomSampler && !!host.depthSampleView
    && tiers.ready('ssr') && !!host.ssrPipeline;

  const chainReady = !!(host.bloomChain && host.bloomChainPipelines);
  const legacyReady = !!(host.bloomExtractPipeline && host.bloomBlurPipeline
    && host.bloomBlurTexture && host.bloomTempTexture);
  const composite = !!host.bloomCompositePipeline && (chainReady || legacyReady)
    && !!host.bloomSceneTexture && !!host.depthTexture;
  const bloom = composite && postGates.bloom > 0 ? (chainReady ? 'chain' : 'legacy') : null;
  const shade = taa && composite && !!host.sceneShadePipeline;
  // Every frame TAA does not resolve, overview included — and focus frames
  // while the TAA pipelines are still compiling.
  const fxaa = composite && !taa && !!postGates.fxaa && host.fxaaEnabled !== false
    && tiers.ready('fxaa') && !!host.fxaaPipeline && !!host.bloomCompositeFxaaPipeline;

  // History: TAA always, motion blur only while it has a non-zero mix (high
  // sim speed). A frame that skips the copy leaves a stale history behind, so
  // the next blur frame waits one copy before blending (motionBlurAmount).
  const motionBlur = postGates.motionBlur > 0.01 && speedMotionBlur(host) > 0;
  const history = taa || motionBlur;
  if (!history) host._historyValid = false;
  // A texture copy needs one format on both sides: the resolved frame under
  // TAA, the raw scene for motion blur alone. Going from one to the other
  // starts a new history, which it would have to anyway.
  host.historyFormat = taa ? TAA_FORMAT : host.pipelineCache!.sceneFormat;
  if (host.prevSceneTexture && host.prevSceneTexture.format !== host.historyFormat) {
    host._releasePostTarget('history');
  }

  return {
    ...base,
    overview,
    postGates,
    msaa,
    shadow,
    shadowDevice: shadow ? focused : null,
    shadowFit,
    taa,
    shade,
    fxaa,
    ssr,
    bloom,
    composite,
    motionBlur,
    history,
    depth: msaa ? 'depthResolved' : 'depth'
  };
}

/** Build the pass list once per visualizer; lifetimes call back into the host. */
export function buildFrameGraph(host: Host): FrameGraph<FrameCtx> {
  const life = host._postTargetLifetimes();
  const graph = new FrameGraph<FrameCtx>({
    label: 'webgpu-frame',
    strict: !!import.meta.env?.DEV,
    releaseAfterFrames: POST_TARGET_RELEASE_FRAMES
  });
  const sceneOut = (ctx: FrameCtx) => (ctx.taa ? 'taaColor' : 'sceneColor');

  graph
    .addResource('simBuffers')
    .addResource('sceneColor')
    .addResource('gbuffer')
    .addResource('depth')
    .addResource('sceneColorMsaa', { lifetime: life.msaa })
    .addResource('gbufferMsaa', { lifetime: life.msaa })
    .addResource('depthMsaa', { lifetime: life.msaa })
    .addResource('depthResolved', { lifetime: life.msaa })
    .addResource('taaColor', { lifetime: life.taa })
    .addResource('ssrColor', { lifetime: life.ssr })
    .addResource('fxaaSource', { lifetime: life.fxaa })
    // Last frame's image: valid at frame start, written at the end.
    .addResource('history', { imported: true, lifetime: life.history })
    .addResource('shadowMap', { lifetime: host.shadowMap!.lifetime() })
    // n³ texture + line / particle buffers: focus, medium tier and up only.
    .addResource('fieldVolume', { lifetime: fieldVolumeLifetime(host) })
    // Particles + two grids of the liquid solver: Heron in focus only.
    .addResource('heronLiquid', { lifetime: heronLiquidLifetime(host) })
    // The same solver for Kelvin's drops (a small grid, a few dozen particles): Kelvin in focus only.
    .addResource('kelvinLiquid', { lifetime: kelvinLiquidLifetime(host) })
    // The MHD duct's lattice-Boltzmann slice (about 1 MB): MHD in focus only.
    .addResource('mhdSlice', { lifetime: mhdSliceLifetime(host) })
    // Two depth targets, a thickness target and a scene copy: only while a liquid is drawn as a surface.
    .addResource('fluidSurface', { lifetime: fluidSurfaceLifetime(host) })
    .addResource('bloom')
    .addResource('canvas');

  graph.addPass('compute', {
    writes: ['simBuffers'],
    encode: (encoder, res, ctx) => encodeCompute(host, encoder, ctx, res)
  });
  // Its own compute pass, so `?gpuTiming=1` reports it apart from the rest.
  graph.addPass('field-volume', {
    enabled: (ctx) => !!ctx.fieldVolume,
    reads: ['simBuffers'],
    writes: ['fieldVolume'],
    encode: (encoder, res, ctx) => ctx.fieldVolume!.encode(encoder, res.timestamps('both'))
  });
  // The liquid's emit / substeps / export, in its own passes so `?gpuTiming=1`
  // reports the solver apart from the stateless particles.
  graph.addPass('heron-liquid', {
    enabled: (ctx) => !!ctx.heronLiquid,
    reads: ['simBuffers'],
    writes: ['heronLiquid'],
    encode: (encoder, _res, ctx) => ctx.heronLiquid!.encode(encoder)
  });
  graph.addPass('kelvin-liquid', {
    enabled: (ctx) => !!ctx.kelvinLiquid,
    reads: ['simBuffers'],
    writes: ['kelvinLiquid'],
    encode: (encoder, _res, ctx) => ctx.kelvinLiquid!.encode(encoder)
  });
  graph.addPass('mhd-slice', {
    enabled: (ctx) => !!ctx.mhdSlice,
    reads: ['simBuffers'],
    writes: ['mhdSlice'],
    encode: (encoder, _res, ctx) => ctx.mhdSlice!.encode(encoder)
  });
  // Before the scene: receivers sample the map through the frame group.
  graph.addPass('shadow', {
    enabled: (ctx) => ctx.shadow,
    reads: ['simBuffers'],
    writes: ['shadowMap'],
    encode: (encoder, res, ctx) => {
      ctx.shadow = encodeShadow(host, encoder, ctx, res);
      return ctx.shadow;
    }
  });
  graph.addPass('scene', {
    reads: (ctx) => [
      'simBuffers',
      ...(ctx.shadow ? ['shadowMap'] : []),
      ...(ctx.fieldVolume ? ['fieldVolume'] : []),
      ...(ctx.heronLiquid ? ['heronLiquid'] : []),
      ...(ctx.kelvinLiquid ? ['kelvinLiquid'] : []),
      ...(ctx.mhdSlice ? ['mhdSlice'] : [])
    ],
    // MSAA resolves colour + G-buffer into the single-sample targets; depth
    // has no resolveTarget, so the plain depth is not written on those frames.
    writes: (ctx) => (ctx.msaa
      ? ['sceneColorMsaa', 'gbufferMsaa', 'depthMsaa', 'sceneColor', 'gbuffer']
      : ['sceneColor', 'gbuffer', 'depth']),
    encode: (encoder, res, ctx) => encodeScene(host, encoder, ctx, res)
  });
  graph.addPass('depth-resolve', {
    enabled: (ctx) => ctx.msaa,
    reads: ['depthMsaa'],
    writes: ['depthResolved'],
    encode: (encoder, res) => encodeDepthResolve(host, encoder, res)
  });
  // The liquid as a surface, over the resolved scene colour: after the scene
  // (it refracts it and is hidden by its depth), before SSR, TAA and bloom
  // (so they treat it as part of the scene).
  graph.addPass('fluid-surface', {
    enabled: (ctx) => !!ctx.heronLiquid?.surfaceOn,
    reads: (ctx) => ['heronLiquid', 'sceneColor', ctx.depth],
    writes: ['fluidSurface', 'sceneColor'],
    encode: (encoder, res, ctx) => ctx.heronLiquid!.encodeSurface(encoder, ctx.msaa, res)
  });
  graph.addPass('ssr', {
    enabled: (ctx) => ctx.ssr,
    reads: (ctx) => ['sceneColor', 'gbuffer', ctx.depth],
    writes: ['ssrColor'],
    encode: (encoder, res, ctx) => {
      // The composite must not weight a reflection nothing wrote this frame.
      ctx.ssr = host._dispatchSsr(encoder, ctx.msaa, res.timestamps('both'));
      return ctx.ssr;
    }
  });
  // Everything read from the jittered depth has to be in the image TAA
  // averages; see passes/scene-shade.wgsl.
  graph.addPass('scene-shade', {
    enabled: (ctx) => ctx.shade,
    reads: (ctx) => ['sceneColor', ctx.depth, ...(ctx.ssr ? ['ssrColor'] : [])],
    writes: ['sceneColor'],
    encode: (encoder, res, ctx) => {
      ctx.shade = encodeSceneShade(host, encoder, ctx, res);
      return ctx.shade;
    }
  });
  // Before bloom, so everything downstream sees the stabilised image.
  graph.addPass('taa', {
    enabled: (ctx) => ctx.taa,
    reads: (ctx) => ['sceneColor', ctx.depth, 'history'],
    writes: ['taaColor'],
    encode: (encoder, res, ctx) => {
      ctx.taa = host._encodeTaaResolve(encoder, ctx.msaa, res.timestamps('both'));
      return ctx.taa;
    }
  });
  graph.addPass('bloom', {
    enabled: (ctx) => ctx.bloom !== null,
    reads: (ctx) => [sceneOut(ctx)],
    writes: ['bloom'],
    encode: (encoder, res, ctx) => {
      const ok = encodeBloom(host, encoder, ctx, res);
      if (!ok) ctx.bloom = null;
      return ok;
    }
  });
  graph.addPass('composite', {
    enabled: (ctx) => ctx.composite,
    reads: (ctx) => [
      sceneOut(ctx),
      ctx.depth,
      ...(ctx.bloom ? ['bloom'] : []),
      ...(ctx.ssr ? ['ssrColor'] : []),
      ...(ctx.motionBlur ? ['history'] : [])
    ],
    writes: (ctx) => [ctx.fxaa ? 'fxaaSource' : 'canvas'],
    encode: (encoder, res, ctx) => encodeComposite(host, encoder, ctx, res)
  });
  graph.addPass('fxaa', {
    enabled: (ctx) => ctx.fxaa,
    reads: ['fxaaSource'],
    writes: ['canvas'],
    encode: (encoder, res, ctx) => encodeFxaa(host, encoder, ctx, res)
  });
  graph.addPass('history', {
    enabled: (ctx) => ctx.history,
    reads: (ctx) => [sceneOut(ctx)],
    writes: ['history'],
    encode: (encoder, _res, ctx) => encodeHistoryCopy(host, encoder, ctx)
  });
  return graph;
}

export const renderEncodeMethods: ThisType<Host> & {
  renderAnomalyWalls(
    renderPass: GPURenderPassEncoder,
    segDevice: DeviceInstance | null | undefined
  ): void;
  _dispatchSsr(encoder: GPUCommandEncoder, msaaActive: boolean,
    timestampWrites?: GPUComputePassTimestampWrites): boolean;
  _encodeTaaResolve(encoder: GPUCommandEncoder, msaaActive: boolean,
    timestampWrites?: GPURenderPassTimestampWrites): boolean;
  _encodeFrame(
    profiler: PerformanceProfiler,
    globalUniforms: GPUBuffer,
    gpuContext: GPUCanvasContext,
    cull: Host['overviewCull'],
    cullActive: boolean,
    isDeviceVisible: (device: RenderDevice) => boolean,
    fdtdSlice: ReturnType<Host['updateFdtdSlice']>,
    fieldVolume?: FieldVolumePass | null,
    heronLiquid?: HeronLiquidPass | null,
    kelvinLiquid?: KelvinLiquidPass | null,
    mhdSlice?: MhdSlicePass | null
  ): void;
} = {
  renderAnomalyWalls(
    renderPass: GPURenderPassEncoder,
    segDevice: DeviceInstance | null | undefined
  ) {
    if (!this.anomalyWallPipeline || !this.magneticWallBuffer || !segDevice) return;
    if (this.anomalousEffectsEnabled === false) return;
    if (!this.profiler || !this.anomalyWallParamsBuffer) return;

    const envelope = (segDevice as RenderDevice)._anomalyT || 0;
    if (envelope <= 0.001) return;

    const quality = this.profiler.qualityLevel;
    const shellCount = quality < 0.6 ? 3 : 5;

    // WallParams: intensity, shellCount, innerRadius, spacing, shellThickness, height
    wallParams[0] = envelope; wallParams[1] = shellCount; wallParams[2] = 1.6;
    wallParams[3] = 0.55; wallParams[4] = 0.06; wallParams[5] = 8.0;
    writeQueueBuffer(this.device, this.anomalyWallParamsBuffer, wallParams);

    const bindGroup = this.anomalyWallBindGroup;
    if (!bindGroup) return;
    renderPass.setPipeline(this.anomalyWallPipeline);
    renderPass.setBindGroup(1, bindGroup);
    renderPass.setVertexBuffer(0, this.magneticWallBuffer.vertexBuffer);
    renderPass.setIndexBuffer(this.magneticWallBuffer.indexBuffer, 'uint16');
    renderPass.drawIndexed(this.magneticWallBuffer.indexCount, 1);
  },

  /**
   * Encode the temporal AA resolve pass (ADR-0005 WS2). The gate lives in
   * frameContext(); this only bails when its bind group or target is missing.
   *
   * @returns true if the pass was encoded, so the composite reads the resolve
   *   target instead of the raw scene.
   */
  _encodeTaaResolve(encoder, msaaActive, timestampWrites) {
    const bindGroup = msaaActive
      ? (this.taaBindGroupResolved || this.taaBindGroup)
      : this.taaBindGroup;
    if (!bindGroup || !this.taaResolveView || !this.taaPipeline || !this.taaParamsBuffer
        || !this.cameraController) {
      this._taaHistoryValid = false;
      return false;
    }

    const camera = this.cameraController;
    const viewProj = camera.getViewProjMatrix();
    const invViewProj = camera.invertMatrix(viewProj);
    const prevViewProj = this._taaPrevViewProj;
    // Without a previous matrix there is nothing to reproject from, whatever
    // the history texture happens to hold.
    const historyValid = this._taaHistoryValid === true && !!prevViewProj;

    const params = taaParams;
    params.set(invViewProj, 0);
    params.set(prevViewProj ?? viewProj, 16);
    params[32] = 1 / Math.max(this.canvas.width || 1, 1);   // texelSize
    params[33] = 1 / Math.max(this.canvas.height || 1, 1);
    params[34] = TAA_HISTORY_WEIGHT;                        // alpha
    params[35] = historyValid ? 1 : 0;
    writeQueueBuffer(this.device, this.taaParamsBuffer, params);

    const pass = encoder.beginRenderPass({
      label: 'taa-resolve-pass',
      colorAttachments: [{
        view: this.taaResolveView,
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear', storeOp: 'store'
      }],
      timestampWrites
    });
    pass.setPipeline(this.taaPipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();

    // Cache this frame's matrix for the next reprojection. Copy it into a
    // kept array: the camera hands back a fresh one today, but this must not
    // depend on that.
    (this._taaPrevViewProj ??= new Float32Array(16)).set(viewProj);
    return true;
  },

  /**
   * Encode the SSR compute pass. View-space march parameters are in world
   * units; the camera's own projection is uploaded (plus its inverse) so the
   * shader unprojects depth exactly the way the scene pass projected it.
   */
  _dispatchSsr(encoder, msaaActive, timestampWrites) {
    // On an MSAA frame, bind the manually resolved depth (depth-resolve.wgsl
    // ran earlier this frame) instead of the regular single-sample depth —
    // see docs/LIGHTING_RIG.md / docs/BINDINGS.md.
    const bindGroup = msaaActive ? (this.ssrBindGroupResolved || this.ssrBindGroup) : this.ssrBindGroup;
    if (!this.cameraController || !this.ssrParamsBuffer || !this.ssrPipeline || !bindGroup) {
      return false;
    }
    const proj = this.cameraController.getProjMatrix();
    const invProj = this.cameraController.invertMatrix(proj);

    const params = ssrParams;
    params.set(invProj, 0);
    params.set(proj, 16);
    params[32] = this.ssrWidth || 1;          // outSize
    params[33] = this.ssrHeight || 1;
    params[34] = this.canvas.width || 1;      // depthSize (full-res)
    params[35] = this.canvas.height || 1;
    params[36] = 48;                          // maxSteps
    params[37] = 0.14;                        // marchStride (view-space units)
    params[38] = 24.0;                        // maxDistance
    params[39] = 0.55;                        // thickness
    params[40] = 1.0;                         // strength (gate applied on the composite)
    params[41] = 0.12;                        // edgeFade
    params[42] = 0.85;                        // jitter
    writeQueueBuffer(this.device, this.ssrParamsBuffer, params);

    const pass = encoder.beginComputePass({ label: 'ssr', timestampWrites });
    pass.setPipeline(this.ssrPipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(
      Math.ceil((this.ssrWidth || 1) / 8),
      Math.ceil((this.ssrHeight || 1) / 8)
    );
    pass.end();
    return true;
  },

  /** One frame: settle gates, run the graph, submit, schedule the timestamp readback. */
  _encodeFrame(profiler, globalUniforms, gpuContext, cull, cullActive, isDeviceVisible, fdtdSlice, fieldVolume = null, heronLiquid = null, kelvinLiquid = null, mhdSlice = null) {
    const ctx = frameContext(this, {
      profiler, globalUniforms, gpuContext, cull, cullActive, isDeviceVisible, fdtdSlice, fieldVolume, heronLiquid, kelvinLiquid, mhdSlice
    });
    const graph = (this._frameGraph ??= buildFrameGraph(this));
    const encoder = this.device.createCommandEncoder({ label: 'frame' });
    const report: FrameGraphReport = graph.execute(encoder, ctx, profiler.gpuTimestampTarget());
    this._frameGraphReport = report;

    // What actually ran — passes clear their gate when they bail.
    profiler.msaaActive = ctx.msaa;
    profiler.taaActive = ctx.taa;
    profiler.fxaaActive = ctx.fxaa;
    this._taaActive = ctx.taa;
    this._ssrActive = ctx.ssr;
    this._shadowActive = ctx.shadow;

    // Per-frame uploads that must see what the graph decided: receivers only
    // sample the map on frames the shadow pass encoded, and the uniform ring
    // goes up in one writeBuffer after every draw picked its slot. Both land
    // on the queue before the submit below.
    this.shadowMap?.upload(ctx.shadow, ctx.shadowFit);
    this.uniformRing?.flush();
    // The render loop uploaded the camera's own view-projection before the TAA
    // gate was known; the scene draws with the jittered one.
    if (ctx.taa && this.rasterViewProj) writeQueueBuffer(this.device, globalUniforms, this.rasterViewProj);

    profiler.endFrameCpu();
    this.device.queue.submit([encoder.finish({ label: 'frame' })]);
    this.framesSubmitted = (this.framesSubmitted ?? 0) + 1;

    // Resolve timestamps asynchronously (guarded against overlapping map/submit)
    if (profiler.timingEnabled) {
      profiler.scheduleResolveTimestamps(report.timedPasses, report.queriesUsed);
    }

    // Not after a frame `captureCanvasFrame()` rendered on demand: that would
    // start a second rAF chain beside the running one (test-hooks.ts).
    if (!this._frameOnDemand) requestAnimationFrame((t) => this.render(t));
  }
};
