/**
 * Canonical device-layer types (Wave 3).
 *
 * This is the single source of truth for the device plugin contract and for the
 * structural shape of the objects the update/render mixins bind to. It replaces
 * the hand-maintained `device-registry-types.d.ts` stub.
 */

import type { DevicePhysicsState, HeronLayout } from '../renderers/shared/device-physics';
import type { PipelineLayoutCache, BindGroupLayoutName } from '../pipeline-layout-cache';
import type { BindGroupCache } from '../renderers/shared/bind-group-cache';
import type { DeviceMeshLayout, InstanceArray } from '../device-mesh-layouts';
import type { OverviewCullPass } from './overview-cull';
import type { DeviceDashboardDefaults } from './device-config';
import type { DevicePart } from './device-render';
import type { UniformRing } from '../visualizer/uniform-ring';
import type { StaticBundles } from '../visualizer/render-bundles';

/** What a draw records into: the live scene pass, or a render bundle (render-bundles.ts). */
export type RenderEncoder = GPURenderPassEncoder | GPURenderBundleEncoder;

export type { BindGroupLayoutName };

// ── Geometry / GPU helper shapes ───────────────────────────────────

/** Indexed mesh upload produced by the geometry builders. */
export interface MeshBuffers {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  vertexCount?: number;
}

/** Non-indexed mesh (coil ribbons). */
export interface VertexOnlyBuffers {
  vertexBuffer: GPUBuffer;
  vertexCount: number;
}

/** A glTF housing part ready to draw. */
export interface GltfDrawable {
  name: string;
  instanceBuffer: GPUBuffer;
  gpu: MeshBuffers;
  propId?: string;
  /** Bench that owns this prop — drives which device draws it and its emissive. */
  deviceId?: string;
  role?: string | null;
  loadPolicy?: 'resident' | 'focus';
  emissiveScale?: number;
  ringIndex?: number;
  annotationId?: string | null;
  albedoTexture?: GPUTexture | null;
}

// ── Per-frame contexts ─────────────────────────────────────────────

/** Per-frame update context passed to device update strategies. */
export interface DeviceUpdateContext {
  deltaTime: number;
  qualityScale: number;
  ringIndex: number;
  scaledParticleCount: number;
  drive: number;
}

/** Effect particle push helper supplied to updateEffects hooks. */
export type EffectPushParticle = (x: number, y: number, z: number, phaseEncoded: number) => void;

export interface DeviceEffectContext extends DeviceUpdateContext {
  budget: number;
  energy: number;
  speedMult: number;
  time: number;
  gate: (value: number, low: number, high: number) => number;
  pushParticle: EffectPushParticle;
}

export interface DeviceFlowPathContext extends DeviceUpdateContext {
  energy: number;
  time: number;
  count: number;
  writePath: (i: number, x: number, y: number, z: number, strength: number, life: number) => void;
}

export interface DeviceEnergyContext {
  deltaTime: number;
  speedNorm: number;
  overdriveBoost: number;
  time: number;
}

export interface DeviceUniformExtras {
  batteryCharge?: number;
  solarFlag?: number;
}

// ── Instance-side structural types ─────────────────────────────────

/** SEG's base plate footprint, mirrored from visualizer.baseInstanceBuffer. */
export interface HeronFlowGeometry {
  apexY: number;
  supplyX: number;
  drainBasinY: number;
}

/**
 * Geometry surface consumed by the update/render mixins (DeviceGeometry).
 * Buffers are null until the matching device mesh is built.
 */
export interface DeviceGeometryLike {
  flowPathParticles: GPUBuffer | null;
  flowPathCount: number;
  fieldLineParticles?: GPUBuffer | null;
  meshCylinderCount?: number;
  meshRingCount?: number;
  meshTubeCount?: number;
  meshPanelCount?: number;
  ringInstances?: GPUBuffer | null;
  tubeInstances?: GPUBuffer | null;
  panelInstances?: GPUBuffer | null;
  statorRingBuffer?: GPUBuffer | null;
  wiringBuffer?: GPUBuffer | null;
  baseBuffer?: GPUBuffer | null;
  rollerInstances?: GPUBuffer | null;
  /** Upload mesh cylinders; true when the buffer was reallocated. */
  writeRollerInstances?: (instanceParts: InstanceArray[]) => boolean;
  fluxSegmentBuffer?: GPUBuffer | null;
  fluxTotalSegments?: number;
  /** Heron's Fountain jet/basin geometry, set from the active build preset. */
  heronFlow?: HeronFlowGeometry | null;
  updateElectromagnetLayout?: (numCoils: number, offsetAngleDeg: number) => void;
}

/** One ring of the computed SEG roller/stator layout (see seg-layout.js computeSEGLayout). */
export interface SegLayoutRing {
  index: number;
  fullCount: number;
  count: number;
  orbitRadiusM: number;
  rollerRadiusM: number;
  rollerDiameterM: number;
  rollerHeightM: number;
  statorInnerM: number;
  statorOuterM: number;
  statorHeightM: number;
  statorY: number;
  gapM: number;
  speed: number;
}

/** Full computed SEG layout — literature-grounded roller/stator geometry. */
export interface SegLayout {
  name: string;
  preset: string;
  worldScale: number;
  gapM: number;
  shaftRadiusM: number;
  shaftHeightM: number;
  statorHeightM: number;
  basePlateRadiusM: number;
  cameraOffset: number[];
  rings: SegLayoutRing[];
  ringCount: number;
  totalRollers: number;
  maxRollers: number;
  maxRings: number;
  fluxLinesPerRing: number;
  totalFluxLines: number;
  outerRadiusM: number;
  innerRadiusM: number;
  rollerHeightRatio: number;
  /** Rings and rollers have the four layers of generated/seg-layers.ts; false = one magnet body in copper foil (Roschin–Godin). */
  laminated: boolean;
}

/** SEG structural frame parts, keyed by level. */
export interface SegFrameBuffers {
  labBench?: MeshBuffers | null;
  structural?: MeshBuffers | null;
  controlBox?: MeshBuffers | null;
  safetyCage?: MeshBuffers | null;
  /** computeFrameDimensions() output (seg-frame-model.ts). */
  dims?: { statorH: number; plateY?: number };
}

/**
 * The MultiDeviceVisualizer surface the device mixins reach into. Kept explicit
 * (no index signature) so a renamed scene buffer is a typecheck failure, not a
 * silently missing draw.
 */
export interface VisualizerLike {
  /** Device whose fallback flux lines the field-volume tracer replaces this frame (ADR-0017). */
  fieldVolumeLinesOwner?: string | null;
  /** Bench whose particles the liquid solver draws this frame (ADR-0022). */
  liquidOwner?: string | null;
  /** The liquid pass: its export is drawn through the bench's particle pipeline. */
  heronLiquid?: { draw(): { buffer: GPUBuffer; count: number } | null } | null;
  kelvinLiquid?: { draw(): { buffer: GPUBuffer; count: number } | null } | null;
  /** The plant drive of the frame being rendered (0..1). */
  plantDrive?: number;
  /** `?thermal=1`: every bench is drawn in the IR view (thermal/ir-view.ts). */
  thermalView?: boolean;
  time: number;
  profiler?: {
    qualityLevel: number;
    qualityTier?: string;
    recordDraw?: (n?: number) => void;
    beginFrameDraws?: () => void;
    trackBuffer?: (name: string, size: number, usage: GPUBufferUsageFlags) => unknown;
  } | null;
  pipelineCache?: PipelineLayoutCache | null;
  /** GPU overview cull pass — drives indirect particle draws (ADR-0005 WS4). */
  overviewCull?: OverviewCullPass | null;
  isOverviewMode?: () => boolean;
  /** Compute/vertex/fragment shader source getters (multi-device-shaders.ts). */
  shaders?: {
    segRollerComputeShader?: string;
    segFieldAdvectShader?: string;
    fluxLineTracerShader?: string;
    transformerFluxShader?: string;
  };
  globalUniformBuffer?: GPUBuffer | null;
  /** Per-draw DeviceUniforms slots (visualizer/uniform-ring.ts). */
  uniformRing?: UniformRing | null;
  /** Static-geometry render bundles (visualizer/render-bundles.ts). */
  staticBundles?: StaticBundles | null;

  heronLayout?: (HeronLayout & { name?: string; description?: string }) | null;
  heronLayoutPreset?: string;

  /**
   * This frame's session substeps and drive (`LabSession.plantBatch`): the
   * JS plant steps over these, not the frame's `deltaTime`.
   */
  plantBatch?: { simSteps: readonly number[]; drive: number; held?: boolean } | null;
  simClock?: number;

  // SEG operator physics + layout
  segOmega?: number;
  /** SEG roller phase, rad (seg-kinematics.ts). */
  segPhase?: number;
  /** Per ring, how far the rollers' spin has run from no-slip, rad. */
  segSlipPhase?: readonly number[];
  /** +1 = the SEG's ring poles alternate, −1 = all alike. */
  segPolarity?: number;
  corona?: number;
  segLayout?: SegLayout | null;
  /** Rewrite the layout uniforms when the ring poles turned over (+1 alternating, −1 the same way up). */
  uploadSegLayoutUniforms?(polarity: number): void;
  prototypePreset?: string;
  rollerInstanceCullEnabled?: boolean;
  enhancedRollerBuffer?: MeshBuffers | null;

  // Hardware digital twin (Web Serial / mock) — see hardware-bridge.ts
  hardwareBridge?: {
    isConnected?: boolean;
    mirrorEnabled?: boolean;
    twinMode?: string;
    actualPhase?: number;
    config?: { numCoils?: number };
    coilMask?: number;
  } | null;
  // Electromagnet coil driver — see electromagnet-controller.ts
  emController?: {
    numCoils?: number;
    offsetAngle?: number;
    computeCoilMask?: (phaseDeg: number, dir: number) => number;
    computePwmValues?: (phaseDeg: number, dir: number) => number[] | null;
  } | null;
  // Orbit camera — see camera-controller.ts
  camera?: { camera?: { position?: number[] } } | null;

  // Solar battery gauge (3D cylinder mesh resized from charge level)
  updateBatteryGaugeMesh?: (charge?: number) => void;
  batteryGaugeVertexBuffer?: GPUBuffer;
  batteryGaugeIndexBuffer?: GPUBuffer;
  batteryGaugeIndexCount?: number;

  // Shared uniform buffers
  segLayoutUniformBuffer?: GPUBuffer | null;
  lightingUniformBuffer?: GPUBuffer | null;
  materialTableBuffer?: GPUBuffer | null;

  /** Prefiltered GGX environment chain (ADR-0005 WS2) — bound by segEnhanced. */
  iblResources?: {
    texture: GPUTexture;
    sampler: GPUSampler;
    view: GPUTextureView;
    size: number;
    layers: number;
    byteLength: number;
  } | null;

  // Shared geometry
  cylinderBuffer?: MeshBuffers | null;
  electromagnetCoilBuffer?: MeshBuffers | null;
  kelvinRingBuffer?: MeshBuffers | null;
  deviceTubeBuffer?: MeshBuffers | null;
  solarPanelBuffer?: MeshBuffers | null;
  basePlateBuffer?: MeshBuffers | null;
  statorRingUVBuffer?: MeshBuffers | null;
  wiringUVBuffer?: MeshBuffers | null;
  coreShaftBuffer?: MeshBuffers | null;
  coreMagnetBuffer?: MeshBuffers | null;
  coreTopPlateBuffer?: MeshBuffers | null;
  coreBottomPlateBuffer?: MeshBuffers | null;
  coreBoltBuffer?: MeshBuffers | null;
  connectionRingBuffer?: MeshBuffers | null;
  connectionRingInstances?: GPUBuffer | null;
  standBuffer?: MeshBuffers | null;
  wireBuffers?: MeshBuffers[] | null;
  /** SEG pickup-coil mesh (setup-geometry.ts), drawn by renderPickupCoils. */
  pickupCoilBuffer?: MeshBuffers | null;

  // Instance buffers
  baseInstanceBuffer?: GPUBuffer | null;
  statorRingInstanceBuffer?: GPUBuffer | null;
  coreBoltInstanceBuffer?: GPUBuffer | null;
  coreBoltPositions?: ArrayLike<number>;
  frameStructuralInstanceBuffer?: GPUBuffer | null;
  frameLabBenchInstanceBuffer?: GPUBuffer | null;
  frameControlInstanceBuffer?: GPUBuffer | null;
  frameCageInstanceBuffer?: GPUBuffer | null;

  // SEG frame / housing
  segFrameLevel?: string;
  segFrameBuffers?: SegFrameBuffers | null;
  gltfHousingEnabled?: boolean;
  gltfHousingDrawables?: GltfDrawable[] | null;
  currentView?: string | null;
}

/**
 * Structural view of DeviceInstance as seen by the update/render mixins.
 * The mixins bind against this contract (implementation: `device-instance.ts`).
 */
export interface DeviceInstanceLike {
  readonly id: string;
  device: GPUDevice;
  config: Record<string, unknown> & { core?: unknown };
  visualizer: VisualizerLike;
  geometry: DeviceGeometryLike;

  particleCount: number;
  scaledParticleCount: number;
  maxEffectParticles: number;
  effectParticleCount: number;
  energyLevel: number;
  speedMult: number;
  renderMode: number;
  position: ArrayLike<number>;
  rotation: ArrayLike<number>;
  physicsState: DevicePhysicsState | null;
  meshCylinderCount?: number;
  /** Overview mesh LOD ladder: full | simplified | proxy | skip */
  _meshDrawDetail?: string;
  /** GPU particle LOD level 0..3 assigned by the overview cull pass. */
  particleLodLevel?: number;
  /** Particle count before LOD when the GPU cull path drives this device. */
  particleBaseCount?: number;
  fieldLineCount: number;

  computeManager: {
    updateComputeUniforms: (
      time: number,
      ringIndex: number,
      particleCount: number,
      speed: number,
      physicsState: DevicePhysicsState | null,
      lodLevel?: number
    ) => void;
  };
  uniformManager: {
    /** Per-frame material refresh (solar battery emission). */
    updateUniforms: (energyLevel: number, physicsState?: object | null) => void;
    /** Solar only — mirrors instance.batteryCharge into the packed uniform. */
    batteryCharge?: number;
    updateGaugeBuffer?: (position: ArrayLike<number>, ringIndex: number) => void;
  };
  /** DevicePipelineManager instance (device-pipeline-manager.ts). */
  pipelineManager?: {
    fluxSegmentPipeline?: GPURenderPipeline | null;
    /** Swap every render pipeline between its base/MSAA-4x variant (ADR-0005 WS2) — called once per frame from render-passes.ts. */
    applyMsaaState?: (active: boolean) => void;
    /** base / msaa4 / shadow (depth-only casters) — device-pipeline-manager.ts. */
    applyPassVariant?: (variant: 'base' | 'msaa4' | 'shadow') => void;
  };

  // Buffers owned by the instance / delegated from geometry
  materialUniformBuffer: GPUBuffer;
  particles: GPUBuffer;
  effectsParticles: GPUBuffer | null;
  fieldLineParticles: GPUBuffer | null;
  rollerInstances: GPUBuffer | null;
  coilInstances?: GPUBuffer | null;
  coilMaterialBuffer?: GPUBuffer | null;
  ringMaterialBuffer?: GPUBuffer | null;
  shaftInstanceBuffer?: GPUBuffer | null;
  magnetInstanceBuffer?: GPUBuffer | null;
  topPlateInstanceBuffer?: GPUBuffer | null;
  bottomPlateInstanceBuffer?: GPUBuffer | null;
  gaugeInstanceBuffer?: GPUBuffer | null;

  // Pipelines
  particlePipeline: GPURenderPipeline;
  rollerPipeline?: GPURenderPipeline | null;
  fieldLinePipeline?: GPURenderPipeline | null;
  segEnhancedPipeline?: GPURenderPipeline | null;
  segRollerPipeline?: GPURenderPipeline | null;
  coilPipeline?: GPURenderPipeline | null;
  ringPipeline?: GPURenderPipeline | null;
  /** Getter proxying pipelineManager.energyArcPipeline (device-instance.ts). */
  energyArcPipeline?: GPURenderPipeline | null;

  // Scratch buffers lazily allocated by the mixins
  _flowPathData?: Float32Array<ArrayBuffer>;
  _effectParticleData: Float32Array<ArrayBuffer>;
  _bindGroupCache?: BindGroupCache;
  /** Draw label → DEVICE_PART it bound (getRendererInfo().segPartModes). */
  _partLabels?: Record<string, number>;

  // Solar energy proxies (synced from DevicePhysicsState per device)
  batteryCharge?: number;
  flowEnergyLevel?: number;
  voltageEnergyLevel?: number;

  // SEG roller / coil / flux / arc state
  rollerComputeUniformBuffer?: GPUBuffer | null;
  rollerComputePipeline?: GPUComputePipeline | null;
  rollerComputeBindGroup?: GPUBindGroup | null;
  fieldAdvectUniformBuffer?: GPUBuffer | null;
  fieldAdvectPipeline?: GPUComputePipeline | null;
  fieldAdvectBindGroup?: GPUBindGroup | null;
  fluxTracerUniformBuffer?: GPUBuffer | null;
  fluxCoilBoostBuffer?: GPUBuffer | null;
  fluxTracerPipeline?: GPUComputePipeline | null;
  fluxTracerBindGroup?: GPUBindGroup | null;
  fluxSegmentRenderBindGroup?: GPUBindGroup | null;
  transformerFluxUniformBuffer?: GPUBuffer | null;
  transformerFluxPipeline?: GPUComputePipeline | null;
  transformerFluxBindGroup?: GPUBindGroup | null;
  transformerFluxLineCount?: number;
  fieldLineEnabled?: boolean;
  /** Flat [x0,z0, x1,z1, ...] roller position scratch buffer, sized for the active layout. */
  _rollerPositions?: Float32Array;
  electromagnetInstances?: GPUBuffer | null;
  _lastCoilCount?: number;
  coilEnergies?: Float32Array;
  pwmEnergyLevel?: number;
  arcSegments?: GPUBuffer | null;
  arcSegmentCount?: number;
  energyArcEnabled?: boolean;

  getRingIndex: () => number;

  // Mixin methods (bound onto the instance by device-instance.ts)
  _ensureBgCache: () => BindGroupCache;
  _cacheBg: (
    key: string,
    layoutName: BindGroupLayoutName,
    entries: GPUBindGroupEntry[],
    label?: string,
    token?: unknown
  ) => GPUBindGroup;
  _packDeviceUniforms: (out: Float32Array, base: number, renderMode: number, yOffset?: number) => void;
  _computeEnergyLevel: (deltaTime: number) => void;
  updateDeviceFlowPaths: (deltaTime: number) => void;
  updateEmitterEffects: (deltaTime: number, qualityScale: number) => void;
  renderDeviceMesh: (renderPass: RenderEncoder) => void;
  renderStand: (renderPass: RenderEncoder) => void;
  renderBase: (renderPass: RenderEncoder) => void;
  renderGltfHousing: (renderPass: RenderEncoder) => void;
  /** Draw a non-SEG bench's own CAD props in its focus view (ADR-0005 WS1). */
  renderGltfDeviceProps: (renderPass: RenderEncoder) => void;
  _drawGltfPropsForDevice: (renderPass: RenderEncoder, deviceId: string) => void;
  renderFrame: (renderPass: RenderEncoder) => void;
  renderStatorRings: (renderPass: RenderEncoder) => void;
  renderWiring: (renderPass: RenderEncoder) => void;
  renderCore: (renderPass: RenderEncoder) => void;
  renderPickupCoils: (renderPass: RenderEncoder) => void;
  renderWires: (renderPass: RenderEncoder) => void;
  renderSegRollers: (renderPass: RenderEncoder) => void;
  /** Depth-only key-light casters (shadow pass, #225 §4). */
  renderShadowCasters: (renderPass: GPURenderPassEncoder) => void;
  _uniformRing: () => UniformRing;
  /** `@group(1) @binding(1)` resource: the uniform ring, one DeviceUniforms wide. */
  _deviceUniformResource: () => GPUBufferBinding;
  /** Stable dynamic offset of this device's `part` slot in the uniform ring. */
  _deviceUniformOffset: (part: DevicePart, label?: string) => number;
  _refreshDeviceUniforms: () => void;
  segPartModes: () => Record<string, number>;
  _enhancedBindGroup: (instanceBuffer: GPUBuffer, keySuffix?: string) => GPUBindGroup;
  _rollerBindGroup: (instanceBuffer: GPUBuffer, keySuffix?: string) => GPUBindGroup;
}

// ── Plugin contract ────────────────────────────────────────────────

/** The bench's four particle uniforms, `physics0..3` in common/compute-uniforms.wgsl. */
export type ParticleParams = readonly [number, number, number, number];

/** What `particleUniforms` may read besides the plant state. */
export interface ParticleUniformContext {
  /** Scene time, s (follows the speed slider). */
  time: number;
  /** Operator drive this frame, 0..1. */
  drive: number;
}

/**
 * The half of a bench that is only needed once it is on screen: its instanced
 * mesh, its effect sprites and the CPU twin of its shader path. Lives in the
 * bench's own `*-draw.ts`, fetched through `DevicePlugin.loadDraw` on first
 * draw (device-draw.ts), so a new bench does not grow the entry chunk by it.
 */
export interface DeviceDrawModule {
  /**
   * Cylinder instances for a plant state (null before the first step).
   * `time` is a wall-clock second counter for idle motion; `ir` is `?thermal=1`.
   */
  mesh: (
    state: Partial<DevicePhysicsState> | null | undefined,
    view: { time: number; ir?: boolean }
  ) => { cylinders: () => InstanceArray };

  /** Populate the effect particle buffer; return true if handled. */
  updateEffects?: (instance: DeviceInstanceLike, ctx: DeviceEffectContext) => boolean;

  /**
   * CPU twin of the bench's `pos*` function in particle-compute.wgsl (WebGL2):
   * where parcel `idx` is, from the same `particleUniforms` the shader gets.
   * An optional fourth value is a 0..1 speed the WebGL2 shader tints by.
   */
  particlePosition?: (idx: number, phase: number, time: number, p: ParticleParams) => readonly number[];
}

/** Default roller-pipeline material of a bench (device-uniforms.ts); unset fields keep the shared cyan glow. */
export interface DeviceMaterial {
  baseColor?: readonly [number, number, number];
  glowColor?: readonly [number, number, number];
  emission?: number;
}

/**
 * Registry plugin contract — built-in core devices and Quanta catalog entries.
 * Mixins delegate per-device logic to these hooks instead of id branches.
 *
 * A JS-only bench is its catalog row (physics/devices.json), a plugin with
 * these fields, and a `pos*` path function in particle-compute.wgsl
 * (docs/AGENTS.md → Add a bench).
 */
export interface DevicePlugin {
  id: string;
  label?: string;
  category?: string;
  /** What the info panel says when the bench is entered (text, not HTML). */
  description?: string;
  /** Element id of the bench's own controls in index.html, shown only while it is in focus. */
  controlsPanelId?: string;
  /** WGSL / uniform shaderMode (from physics/devices.json). Not SimMode. */
  modeIndex?: number;
  /** C++ SimMode when a WASM plant exists. Omit or undefined for JS-only. */
  wasmMode?: number;
  /** Floor layout / particle defaults (core devices share DEVICE_CONFIG entries). */
  defaults?: DeviceDashboardDefaults;
  references?: unknown[];
  telemetrySchema?: Record<string, { label: string; unit?: string; source?: string }>;
  /** Static boot-time mesh (core benches). With `loadDraw`, leave it out: a pad stands in until the chunk lands. */
  meshLayout?: DeviceMeshLayout;
  material?: DeviceMaterial;
  /** Animated flow-path parcels to allocate (WebGPU); written by `updateFlowPaths`. */
  flowPathCount?: number;

  /** Drawing code, fetched on first draw. */
  loadDraw?: () => Promise<DeviceDrawModule>;

  /** `physics0..3` for the bench's particle path, on the GPU and its CPU twin alike. Default zeros. */
  particleUniforms?: (state: DevicePhysicsState, ctx: ParticleUniformContext) => ParticleParams;

  /** Starting xyz of one particle; draw every random number from `rand`. Default: a line up the axis. */
  seedParticle?: (rand: () => number) => [number, number, number];

  createPhysicsState?: () => Partial<DevicePhysicsState>;
  stepPhysics?: (state: DevicePhysicsState, dt: number, drive: number, opts?: object) => void;

  /** Devices that need lazy physics state initialization. */
  needsPhysicsState?: boolean;

  /** Scale factor applied to compute shader speed (SEG couples to segOmega). */
  getComputeSpeed?: (instance: DeviceInstanceLike, baseSpeed: number) => number;

  /** Skip JS plant when WASM owns physics this frame. */
  wasmSkipsJsPhysics?: boolean;

  /** Write this frame's plant state instead of stepping a JS plant (SEG: the operator owns it). */
  mirrorPlant?: (state: DevicePhysicsState) => void;

  /** Sync instance fields after stepDevicePhysics (battery gauge, mesh hot-update, …). */
  syncAfterPhysics?: (instance: DeviceInstanceLike, ctx: DeviceUpdateContext) => void;

  /** Per-frame dynamics not covered by stepPhysics (SEG rollers, coils, frame vibration). */
  updateDynamics?: (instance: DeviceInstanceLike, ctx: DeviceUpdateContext) => void;

  /** Raw device energy 0..1 before exponential smoothing. */
  computeRawEnergy?: (instance: DeviceInstanceLike, ctx: DeviceEnergyContext) => number;

  /** Extra uniform fields for _packDeviceUniforms. */
  buildUniformExtras?: (instance: DeviceInstanceLike) => DeviceUniformExtras;

  /** Animate device-specific flow-path particles; return true if handled. */
  updateFlowPaths?: (instance: DeviceInstanceLike, ctx: DeviceFlowPathContext) => boolean;

  /** Populate effect particle buffer; return true if handled. A `loadDraw` bench has this in its draw module. */
  updateEffects?: (instance: DeviceInstanceLike, ctx: DeviceEffectContext) => boolean;

  /** Whether subtle thermal haze billboards apply at high energy. */
  wantsThermalHaze?: boolean;

  /** WebGPU draw path for device-specific geometry (SEG pipeline, solar gauge, …). */
  drawWebgpu?: (
    instance: DeviceInstanceLike,
    renderPass: GPURenderPassEncoder,
    skipEffects: boolean
  ) => void;

  /** Draw after instanced mesh (e.g. solar battery gauge on top of panel). */
  drawWebgpuOverlay?: (
    instance: DeviceInstanceLike,
    renderPass: GPURenderPassEncoder,
    skipEffects: boolean
  ) => void;
}
