// Depth buffer, SSR, bloom textures, and TAA — the post-stack's always-on
// render targets (scene colour, G-buffer, single-sample depth, bloom chain) and
// every bind-group rebuild. The lazily allocated ones (MSAA set, SSR, TAA
// resolve, history) live in post-targets.ts and are driven by the frame graph.
// Split out of scene-setup.ts (which keeps sky/floor/IBL/canvas-layout) to stay
// under the repo's 700-line cap; see ADR-0009 for the bindHostMethods mixin
// pattern.
import { WebGPUManager, DEPTH_FORMAT } from '../webgpu-manager';
import { packPostUniforms, POST_UNIFORM_FLOATS } from '../seg-lighting-presets';
import { MATERIAL_GBUFFER_FORMAT, type BindGroupLayoutName } from '../pipeline-layout-cache';
import { writeQueueBuffer } from '../gpu-buffer-write';
import { postOutputTransfer } from '../webgpu-init/color-pipeline';
import { BloomChain } from './bloom-chain';
import type { MultiDeviceVisualizer } from '../multi-device-visualizer.js';

type Host = MultiDeviceVisualizer;

/** Bytes of the SsrParams uniform block — see passes/ssr-compute.wgsl. */
export const SSR_PARAMS_BYTES = 176;

/** Bytes of the TaaParams uniform block — see passes/taa-resolve.wgsl. */
export const TAA_PARAMS_BYTES = 144;

function rebuildSceneShadeBindGroups(host: Host): void {
  host.sceneShadeBindGroup = null;
  host.sceneShadeBindGroupResolved = null;
  const { pipelineCache: cache, bloomSampler: sampler, bloomParamsBuffer: buffer, depthSampleView } = host;
  // Released SSR binds the stand-in; the shader does not weight it then.
  const ssrView = host.ssrTextureView ?? host._postPlaceholderSsr?.createView({ label: 'placeholder-ssr' });
  if (!cache || !ssrView || !sampler || !buffer || !depthSampleView) return;
  const group = (depth: GPUTextureView, label: string) => cache.createBindGroup('sceneShade', [
    { binding: 0, resource: { buffer } },
    { binding: 1, resource: depth },
    { binding: 2, resource: ssrView },
    { binding: 3, resource: sampler }
  ], label);
  host.sceneShadeBindGroup = group(depthSampleView, 'scene-shade-bg');
  if (host.depthResolvedSampleView) {
    host.sceneShadeBindGroupResolved = group(host.depthResolvedSampleView, 'scene-shade-bg-resolved');
  }
}

export const scenePostBufferMethods: ThisType<Host> & {
  setupDepthBuffer(): Promise<void>;
  _rebuildDepthResolveBindGroup(): void;
  setupDepthResolvePipeline(): Promise<void>;
  _rebuildSsrBindGroup(): void;
  setupSsrPipeline(): Promise<void>;
  setupBloomTextures(): void;
  _rebuildBloomBindGroups(): void;
  setupBloomPipeline(): Promise<void>;
  setupTaaPipeline(): Promise<void>;
  _rebuildTaaBindGroups(): void;
} = {
  async setupDepthBuffer() {
    if (!this.profiler) return;
    const { width, height } = WebGPUManager.canvasPixelSize(this.canvas);
    const depthFormat = this.depthFormat || this.webgpu.depthFormat || DEPTH_FORMAT;
    if (this.depthTexture) this.depthTexture.destroy();
    // The MSAA set (4× depth + resolved depth) is sized with the scene: drop it
    // and let the frame graph reallocate it the next frame that needs it.
    this._destroyPostTarget('msaa');

    this.depthTexture = this.device.createTexture({
      label: 'scene-depth',
      size: [width, height, 1],
      format: depthFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    // Full aspect for render attachment; depth-only for shader sampling (bloom contact shadow).
    this.depthAttachmentView = this.depthTexture.createView({ label: 'scene-depth' });
    this.depthSampleView = this.depthTexture.createView({ label: 'scene-depth-sample', aspect: 'depth-only' });
    this.profiler.trackTexture('depthBuffer', width, height, depthFormat);
    this._rebuildDepthResolveBindGroup();
  },

  /**
   * SSR compute bind group(s) — depend on depth + scene textures, so rebuilt
   * on resize. Two variants: `ssrBindGroup` binds the regular single-sample
   * depth; `ssrBindGroupResolved` binds `depthResolvedTexture` (ADR-0005 WS2
   * MSAA path — see render-encode.ts `frameContext()`) so SSR never has to know
   * whether MSAA ran this frame, just which bind group to pick.
   */
  _rebuildSsrBindGroup() {
    // No reflection target (SSR gated off / released): nothing to bind.
    this.ssrBindGroup = null;
    this.ssrBindGroupResolved = null;
    if (!this.pipelineCache || !this.ssrTextureView || !this.depthSampleView
        || !this.bloomSceneTexture || !this.bloomSampler || !this.ssrParamsBuffer
        || !this.materialGBufferView) {
      return;
    }
    this.ssrBindGroup = this.pipelineCache.createBindGroup('ssr', [
      { binding: 0, resource: this.depthSampleView },
      { binding: 1, resource: this.bloomSceneTexture.createView() },
      { binding: 2, resource: this.bloomSampler },
      { binding: 3, resource: { buffer: this.ssrParamsBuffer } },
      { binding: 4, resource: this.ssrTextureView },
      { binding: 5, resource: this.materialGBufferView }
    ], 'ssr-bg');

    if (this.depthResolvedSampleView) {
      this.ssrBindGroupResolved = this.pipelineCache.createBindGroup('ssr', [
        { binding: 0, resource: this.depthResolvedSampleView },
        { binding: 1, resource: this.bloomSceneTexture.createView() },
        { binding: 2, resource: this.bloomSampler },
        { binding: 3, resource: { buffer: this.ssrParamsBuffer } },
        { binding: 4, resource: this.ssrTextureView },
        { binding: 5, resource: this.materialGBufferView }
      ], 'ssr-bg-resolved');
    }
  },

  /** Manual MSAA depth-resolve bind group — depends on depthMsaaTexture, so rebuilt on resize. */
  _rebuildDepthResolveBindGroup() {
    this._depthResolveBindGroup = null;
    if (!this.pipelineCache || !this.depthMsaaSampleView) return;
    this._depthResolveBindGroup = this.pipelineCache.createBindGroup('depthResolve', [
      { binding: 0, resource: this.depthMsaaSampleView }
    ], 'depth-resolve-bg');
  },

  /**
   * The depth-resolve pipeline compiles with the MSAA tier, the first frame
   * MSAA is wanted (pipeline-tiers.ts) — a failure there only costs MSAA.
   */
  async setupDepthResolvePipeline() {
    this._rebuildDepthResolveBindGroup();
  },

  async setupSsrPipeline() {
    const cache = this.pipelineCache;
    if (!cache || !this.profiler) return;
    this.ssrEnabled = this.ssrEnabled !== false;

    this.ssrParamsBuffer = this.device.createBuffer({
      label: 'ssr-params',
      size: SSR_PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.profiler.trackBuffer('ssr-params', SSR_PARAMS_BYTES, GPUBufferUsage.UNIFORM);
    // The pipeline compiles the first frame SSR is gated on (pipeline-tiers.ts).
    this._rebuildSsrBindGroup();
  },

  setupBloomTextures() {
    const { width: w, height: h } = WebGPUManager.canvasPixelSize(this.canvas);
    // Scene colour, its MSAA twin, TAA resolve and history share one format:
    // float on the linear colour pipeline, the canvas format on ?color=legacy
    // (webgpu-init/color-pipeline.ts). Every scene pipeline targets it too.
    const cache = this.pipelineCache!;
    const fmt = cache.sceneFormat;
    const bloomFmt = cache.bloomFormat;
    const legacyBloom = cache.colorTargets.mode === 'legacy';

    if (this.bloomSceneTexture) this.bloomSceneTexture.destroy();
    if (this.materialGBufferTexture) this.materialGBufferTexture.destroy();
    if (this.bloomBlurTexture)  this.bloomBlurTexture.destroy();
    if (this.bloomTempTexture)  this.bloomTempTexture.destroy();
    // Lazy targets (MSAA, SSR, TAA, history) are sized with the scene: drop
    // them all; the frame graph reallocates whichever next frame's passes use.
    this._destroyAllPostTargets();
    this._setupPostPlaceholders();
    this.bloomBlurTexture = null;
    this.bloomTempTexture = null;
    this.profiler?.untrackTextures(['bloomBlur', 'bloomTemp', 'bloomChain']);

    this.bloomSceneTexture = this.device.createTexture(
      WebGPUManager.offscreenColorDescriptor({
        label: 'scene-color',
        size: [w, h],
        format: fmt,
        sampleCount: 1
      })
    );
    this.profiler?.trackTexture?.('bloomScene', w, h, fmt);
    // Metalness/roughness G-buffer (ADR-0005 WS2): second color target on the
    // scene pass, written only by seg-enhanced/roller (chrome/nickel + CAD
    // housing), read by SSR to weight reflections by material instead of a
    // Fresnel-only grazing term. Every other scene pipeline masks its second
    // target (MATERIAL_GBUFFER_NO_WRITE), so its texels keep the clear value —
    // metallic=0 / roughness=1, i.e. "non-metal" by default.
    this.materialGBufferTexture = this.device.createTexture(
      WebGPUManager.offscreenColorDescriptor({
        label: 'material-gbuffer',
        size: [w, h],
        format: MATERIAL_GBUFFER_FORMAT,
        sampleCount: 1,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      })
    );
    this.materialGBufferView = this.materialGBufferTexture.createView();
    this.profiler?.trackTexture?.('materialGBuffer', w, h, MATERIAL_GBUFFER_FORMAT);

    if (legacyBloom) {
      // Legacy (?color=legacy) full-resolution extract → blurX → blurY.
      this.bloomChain?.destroy();
      this.bloomChain = null;
      this.bloomBlurTexture = this.device.createTexture({
        label: 'bloom-blur',
        size: [w, h], format: bloomFmt,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
      this.bloomTempTexture = this.device.createTexture({
        label: 'bloom-temp',
        size: [w, h], format: bloomFmt,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
      this.profiler?.trackTexture?.('bloomBlur', w, h, bloomFmt);
      this.profiler?.trackTexture?.('bloomTemp', w, h, bloomFmt);
    } else {
      // Linear pipeline: half-resolution mip chain (visualizer/bloom-chain.ts).
      if (!this.bloomChain || this.bloomChain.format !== bloomFmt) {
        this.bloomChain?.destroy();
        this.bloomChain = new BloomChain(this.device, bloomFmt);
      }
      this.bloomChain.resize(w, h);
      const mip0 = this.bloomChain.sizes[0];
      this.profiler?.trackTexture?.('bloomChain', mip0.width, mip0.height, bloomFmt, 1,
        this.bloomChain.byteSize);
    }
    if (this.bloomParamsBuffer) {
      writeQueueBuffer(
        this.device,
        this.bloomParamsBuffer,
        packPostUniforms({
          width: w,
          height: h,
          preset: this.postPreset,
          ssrEnabled: this.ssrEnabled !== false,
          outputLinearHdr: cache.colorTargets.hdrOutput,
          bloomChainLevels: this.bloomChain?.levels ?? 0,
          outputTransfer: postOutputTransfer(cache.colorTargets)
        })
      );
    }
    this._rebindPostTargets();
  },

  /** Cached bloom bind groups — recreated when bloom textures resize. */
  _rebuildBloomBindGroups() {
    // Released targets bind a 1×1 stand-in (post-targets.ts): the composite
    // always binds history and SSR, and only weights them when they ran.
    const historyTex = this.prevSceneTexture ?? this._postPlaceholderHistory;
    const ssrTex = this.ssrTexture ?? this._postPlaceholderSsr;
    if (!this.pipelineCache || !this.bloomSceneTexture || !historyTex || !ssrTex
        || !this.bloomSampler || !this.bloomParamsBuffer || !this.depthSampleView) {
      return;
    }
    const historyView = historyTex.createView({ label: historyTex.label });
    const ssrView = this.ssrTextureView ?? ssrTex.createView({ label: ssrTex.label });
    // Variants whose input is not allocated must not survive from an earlier build.
    this.bloomExtractBindGroupTaa = null;
    this.bloomCompositeBindGroupTaa = null;
    this.bloomCompositeBindGroupResolved = null;
    this.bloomCompositeBindGroupResolvedTaa = null;
    const cache = this.pipelineCache;
    const paramsBuf = this.bloomParamsBuffer;
    const sampler = this.bloomSampler;
    const mk = (name: BindGroupLayoutName, entries: GPUBindGroupEntry[], label: string) =>
      cache.createBindGroup(name, entries, label);
    const sceneView = this.bloomSceneTexture.createView({ label: 'scene-color' });

    // What the composite reads as "bloom": the legacy blurred temp target, or
    // mip 0 of the linear pipeline's chain (the sum of every level).
    let bloomView: GPUTextureView;
    if (this.bloomChain) {
      if (!this.bloomChain.outputView) return;
      bloomView = this.bloomChain.outputView;
      this.bloomChain.rebuildBindGroups(cache, {
        sampler,
        paramsBuffer: paramsBuf,
        sceneView,
        taaView: this.taaResolveView ?? null
      });
    } else {
      const dirX = this.bloomBlurDirXBuffer;
      const dirY = this.bloomBlurDirYBuffer;
      if (!this.bloomBlurTexture || !this.bloomTempTexture || !dirX || !dirY) return;
      bloomView = this.bloomTempTexture.createView();

      this.bloomExtractBindGroup = mk('bloomExtract', [
        { binding: 0, resource: sceneView },
        { binding: 1, resource: sampler },
        { binding: 2, resource: { buffer: paramsBuf } }
      ], 'bloom-extract-bg');

      this.bloomBlurXBindGroup = mk('bloomBlur', [
        { binding: 0, resource: this.bloomTempTexture.createView() },
        { binding: 1, resource: sampler },
        { binding: 2, resource: { buffer: paramsBuf } },
        { binding: 3, resource: { buffer: dirX } }
      ], 'bloom-blur-x-bg');

      this.bloomBlurYBindGroup = mk('bloomBlur', [
        { binding: 0, resource: this.bloomBlurTexture.createView() },
        { binding: 1, resource: sampler },
        { binding: 2, resource: { buffer: paramsBuf } },
        { binding: 3, resource: { buffer: dirY } }
      ], 'bloom-blur-y-bg');

      // TAA variant of the extract — identical except that the scene input is
      // the TAA resolve target. Picked per frame in render-encode.ts when the
      // TAA pass actually ran, so a gated-off frame cannot read a target
      // nothing wrote.
      if (this.taaResolveView) {
        this.bloomExtractBindGroupTaa = mk('bloomExtract', [
          { binding: 0, resource: this.taaResolveView },
          { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: paramsBuf } }
        ], 'bloom-extract-bg-taa');
      }
    }

    // Composite: two independent axes (scene = raw | TAA, depth = plain |
    // MSAA-resolved), so up to four variants. Picked per frame in
    // render-encode.ts; each falls back towards the plain one.
    const composite = (scene: GPUTextureView, depth: GPUTextureView, label: string) =>
      mk('bloomComposite', [
        { binding: 0, resource: scene },
        { binding: 1, resource: bloomView },
        { binding: 2, resource: sampler },
        { binding: 3, resource: { buffer: paramsBuf } },
        { binding: 4, resource: depth },
        { binding: 5, resource: historyView },
        { binding: 6, resource: ssrView }
      ], label);

    this.bloomCompositeBindGroup = composite(sceneView, this.depthSampleView, 'bloom-composite-bg');
    if (this.taaResolveView) {
      this.bloomCompositeBindGroupTaa = composite(this.taaResolveView, this.depthSampleView, 'bloom-composite-bg-taa');
    }
    // MSAA variants (ADR-0005 WS2) bind depthResolvedTexture for the
    // contact-shadow term: the single-sample depth was never written.
    if (this.depthResolvedSampleView) {
      this.bloomCompositeBindGroupResolved = composite(
        sceneView, this.depthResolvedSampleView, 'bloom-composite-bg-resolved');
      if (this.taaResolveView) {
        this.bloomCompositeBindGroupResolvedTaa = composite(
          this.taaResolveView, this.depthResolvedSampleView, 'bloom-composite-bg-resolved-taa');
      }
    }
  },

  async setupBloomPipeline() {
    const cache = this.pipelineCache;
    if (!cache) return;

    this.bloomSampler = this.device.createSampler({
      label: 'post-linear-clamp',
      magFilter: 'linear', minFilter: 'linear',
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge'
    });

    this.bloomParamsBuffer = this.device.createBuffer({
      label: 'bloom-params',
      size: POST_UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.bloomBlurDirXBuffer = this.device.createBuffer({
      label: 'bloom-blur-dir-x',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.bloomBlurDirYBuffer = this.device.createBuffer({
      label: 'bloom-blur-dir-y',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });

    await cache.ensureBloomPipelines(this.shaders);
    // Legacy pair or mip-chain trio, depending on ?color= — the others stay null.
    this.bloomExtractPipeline = cache.getPipeline('bloomExtract') as GPURenderPipeline | null;
    this.bloomBlurPipeline = cache.getPipeline('bloomBlur') as GPURenderPipeline | null;
    const prefilter = cache.getPipeline('bloomPrefilter') as GPURenderPipeline | null;
    const downsample = cache.getPipeline('bloomDownsample') as GPURenderPipeline | null;
    const upsample = cache.getPipeline('bloomUpsample') as GPURenderPipeline | null;
    this.bloomChainPipelines = prefilter && downsample && upsample
      ? { prefilter, downsample, upsample }
      : null;
    this.bloomCompositePipeline = cache.getPipeline('bloomComposite') as GPURenderPipeline;

    this.device.queue.writeBuffer(this.bloomBlurDirXBuffer, 0, new Float32Array([1, 0, 0, 0]));
    this.device.queue.writeBuffer(this.bloomBlurDirYBuffer, 0, new Float32Array([0, 1, 0, 0]));
    this.setupBloomTextures();
    this._rebuildBloomBindGroups();
  },

  /**
   * Temporal AA resolve pipeline (ADR-0005 WS2). Must run after
   * `setupBloomPipeline`, which allocates the scene / prev-scene / TAA
   * textures the bind groups reference. Targets the scene format: history
   * must not clip on the linear colour pipeline.
   *
   * A failure here only costs TAA: `taaPipeline` stays null and render-loop's
   * gate never opens, so the frame composites straight off the raw scene.
   */
  async setupTaaPipeline() {
    const cache = this.pipelineCache;
    if (!cache || !this.profiler) return;

    this.taaParamsBuffer = this.device.createBuffer({
      label: 'taa-params',
      size: TAA_PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.profiler.trackBuffer('taa-params', TAA_PARAMS_BYTES, GPUBufferUsage.UNIFORM);
    // The pipeline compiles the first frame TAA is gated on (pipeline-tiers.ts).
    this._rebuildTaaBindGroups();
  },

  /**
   * TAA bind groups — depend on the scene / history / depth views, so rebuilt
   * on resize. Two variants for the same reason SSR has two: on an MSAA frame
   * the single-sample depth texture was never written, so the pass reads the
   * manually resolved depth instead.
   *
   * The two passes either side of the resolve that exist for its sake are
   * rebuilt here too: scene-shade (same two depth variants) and FXAA, which
   * stands in for TAA on the frames without it.
   */
  _rebuildTaaBindGroups() {
    rebuildSceneShadeBindGroups(this);
    this.fxaaBindGroup = this.pipelineCache && this.fxaaSourceView && this.bloomSampler
      ? this.pipelineCache.createBindGroup('fxaa', [
        { binding: 0, resource: this.fxaaSourceView },
        { binding: 1, resource: this.bloomSampler }
      ], 'fxaa-bg')
      : null;
    // TAA reads the history, so it has no bind group while history is released.
    this.taaBindGroup = null;
    this.taaBindGroupResolved = null;
    if (!this.pipelineCache || !this.bloomSceneTexture || !this.prevSceneTexture
        || !this.bloomSampler || !this.depthSampleView || !this.taaParamsBuffer) {
      return;
    }
    const cache = this.pipelineCache;
    const entries = (depthView: GPUTextureView): GPUBindGroupEntry[] => [
      { binding: 0, resource: this.bloomSceneTexture!.createView() },
      { binding: 1, resource: this.prevSceneTexture!.createView() },
      { binding: 2, resource: this.bloomSampler! },
      { binding: 3, resource: depthView },
      { binding: 4, resource: { buffer: this.taaParamsBuffer! } }
    ];
    this.taaBindGroup = cache.createBindGroup('taaResolve', entries(this.depthSampleView), 'taa-bg');
    if (this.depthResolvedSampleView) {
      this.taaBindGroupResolved = cache.createBindGroup(
        'taaResolve', entries(this.depthResolvedSampleView), 'taa-bg-resolved'
      );
    }
  }
};
