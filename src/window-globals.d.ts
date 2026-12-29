import type { SEGOperatorState } from './seg-operator-state';
import type { TelemetryHub } from './telemetry-hub';
import type { HeronLayout, DevicePhysicsState } from './renderers/shared/device-physics';
import type { SEGTourPlayer } from './seg-explainer/seg-tour-player';
import type { SegLayout } from './devices/types';
import type { HardwarePanel } from './hardware-panel';
import type { HardwareBridge } from './hardware-bridge';
import type { SEGOperatorPanel } from './seg-operator-panel';
import type { MultiDeviceCamera } from './multi-device-camera';
import type { FdtdHeatmapOverlay } from './fdtd-heatmap-overlay';
import type { MhdProfileOverlay } from './mhd-profile-overlay';
import type { LabAudioHook } from './audio/lab-audio-off';
import type {
  ChargeCouplingReading as ChargeNetworkWindowLink,
  ChargeNetworkSnapshot as ChargeNetworkWindowSnapshot
} from './renderers/shared/charge-network';

/**
 * Minimal window-facing view of SegLayout. Kept separate (rather than reusing
 * SegLayout directly) because window.multiVisualizer may be the untyped WebGL2
 * fallback, whose segLayout field can't be verified against the full shape.
 */
export type SegLayoutSummary = Partial<Pick<SegLayout, 'name' | 'totalRollers' | 'ringCount' | 'cameraOffset'>>;

/** Shared window hooks used by telemetry export, replay, and operator UI. */
export interface MultiVisualizerWindowRef {
  /** The shared plant host (both renderers) — the Circuit Lab hangs off it (#256). */
  session?: import('./session/lab-session').LabSession;
  speedMult?: number;
  segLayoutPreset?: string;
  heronLayoutPreset?: string;
  currentView?: string;
  segFrameLevel?: string;
  cameraController?: MultiDeviceCamera | null;
  devicesEnabled?: Record<string, boolean>;
  anomalousEffectsEnabled?: boolean;
  segLayout?: SegLayoutSummary | null;
  heronLayout?: (HeronLayout & { name?: string; description?: string }) | null;
  devices?: Record<string, {
    physicsState?: DevicePhysicsState | null;
    /** WebGL2 fallback alias for physicsState. */
    physics?: DevicePhysicsState | null;
    flowEnergyLevel?: number;
    particleCount?: number;
  }>;
  segOmega?: number;
  /** WebGPU only — `?fdtd=0` kill switch for the pulse-coil wave slice (ADR-0010). */
  fdtdEnabled?: boolean;
  /** WebGPU only — undefined until first built, null if the pipeline build failed. */
  fdtdSlice?: unknown;
  postExposure?: number;
  postBloomStrength?: number;
  energyPipes?: { flowLevel?: number }[];
  energyNetwork?: {
    couplingEnabled?: boolean;
    getSnapshot?: () => {
      couplingEnabled?: boolean;
      labBudgetW: number;
      totalAllocatedW: number;
      residualW: number;
    } | null;
    setCouplingEnabled?: (enabled: boolean) => void;
  } | null;
  /** Optional live B coupling between plants (ADR-0011) — off by default. */
  fieldNetwork?: {
    couplingEnabled?: boolean;
    getSnapshot?: () => {
      couplingEnabled: boolean;
      links: Record<string, {
        from: string;
        to: string;
        label: string;
        sourceT: number;
        appliedT: number;
        clamped: boolean;
        active: boolean;
        shadowedBy?: string;
      }>;
    } | null;
    getLinkForDestination?: (deviceId: string) => {
      from: string;
      to: string;
      label: string;
      sourceT: number;
      appliedT: number;
      clamped: boolean;
      active: boolean;
      shadowedBy?: string;
    } | null;
    setCouplingEnabled?: (enabled: boolean) => void;
  } | null;
  /** Optional Kelvin seed from the VdG sphere (ADR-0013) — off by default. */
  chargeNetwork?: {
    couplingEnabled?: boolean;
    getSnapshot?: () => ChargeNetworkWindowSnapshot | null;
    getLinkForDestination?: (deviceId: string) => ChargeNetworkWindowLink | null;
    setCouplingEnabled?: (enabled: boolean) => void;
  } | null;
  getSEGLayoutPreset?: () => string;
  setSEGLayoutPreset?: (preset: string) => void;
  getHeronLayoutPreset?: () => string;
  setHeronLayoutPreset?: (preset: string) => void;
  setSegFrameLevel?: (level: string) => void;
  setLightingLook?: (look: string) => void;
  setParticleCount?: (count: number) => void;
  onModeChange?: (mode: string) => void;
  captureParticleSubset?: (deviceId: string, maxCount: number) => Promise<unknown>;
  captureOverviewCull?: () => Promise<unknown>;
  /** WebGPU only: re-read quality / renderScale / taa / fxaa from LabConfig (graphics-panel.ts). */
  applyGraphicsSettings?(): void;
  /** Active lighting look (`studio` | `lab` | `drama`). */
  lightingLook?: string;
  /** The lab mode's say on the liquid solver while `fluid=auto` (lab-mode.ts; read by WebGPU only). */
  fluidPreset?: 'high' | 'off' | null;
  /** Hardware twin bridge, once the panel has attached one. */
  hardwareBridge?: { isConnected: boolean; coast: () => void } | null;
  /** The performance panel, once opened (debug-panel-entry.ts creates it on first use). */
  debugPanel?: { show(): void; hide(): void; toggle(): void; visible: boolean } | null;
  profiler?: {
    benchmarkSamples?: unknown[];
    endBenchmark?: () => unknown;
    getStats?: () => unknown;
    qualityTier?: string;
    /** Showroom hold: post gates never drop below this tier (lab-mode.ts). */
    postTierFloor?: string | null;
    /** WebGPU only — set when the pulse-coil wave slice stepped this frame (ADR-0010). */
    fdtdActive?: boolean;
  } | null;
}

/** Snapshot returned by window.getRendererInfo() (WebGL2 fallback + agent/e2e hooks). */
export interface RendererInfoSnapshot {
  renderer: string;
  /** WebGPU only: frames submitted since boot. */
  frames?: number;
  /** WebGPU only: copy of `window.__gpuErrors` (webgpu-init/gpu-errors.ts). */
  gpuErrors?: import('./webgpu-init/gpu-errors').GpuErrorLog;
  fps: number;
  particleCount: number;
  view: string;
  speedMult: number;
  segOmega: number;
  corona: number;
  segLayoutPreset: string;
  prototypePreset: string;
  anomalousEffectsEnabled: boolean;
  heronLayoutPreset: string;
  devicesEnabled: Record<string, boolean>;
  wasmPhysics: boolean;
  telemetry: unknown;
  devices: Record<string, unknown>;
  debug: unknown;
  intentionalGaps: string[];
  hardwareTwin: unknown;
  chores?: {
    sessionApi: string;
    backend: string;
    killSwitch: boolean;
    adoptedDevice: boolean;
    lastOp?: string | null;
    lastCount?: number;
    lastBackend?: string | null;
    wasmError?: string | null;
  };
  /** WebGPU: bc | etc2 | astc | none. WebGL2 is always none. */
  textureCompression?: string;
  /** Where `LabSession.stepPlant` ran last frame (plant worker vs in-loop) and its cost. */
  plant?: {
    backend: 'worker' | 'in-loop';
    fallbackReason: string | null;
    mainMs: number;
    workerMs: number;
    latencyFrames: number;
    pendingSteps: number;
    droppedResults: number;
    wasmInWorker: boolean;
  };
  /**
   * Lab energy allocator. `fallbackReason` is set once if the WASM bus threw and
   * the JS bus took over; `wasmPlantError` likewise for the in-loop WASM plant.
   */
  /**
   * WebGPU only: renderMode each SEG part's segEnhanced draw bound last frame
   * (read from its uniform slot) — base/labBench 1, stator 2, wiring 3, rest 0.
   */
  segPartModes?: Record<string, number>;
  energyBus?: {
    backend: 'wasm' | 'js';
    fallbackReason: string | null;
    wasmPlantError: string | null;
  };
  /** WebGPU only: formats picked by webgpu-init/color-pipeline.ts (`?color=`, `?hdr=1`). */
  colorPipeline?: {
    mode: 'linear' | 'legacy';
    canvasFormat: string;
    outputFormat: string;
    sceneFormat: string;
    bloomFormat: string;
    hdrOutput: boolean;
    /** Mip-chain bloom depth; 0 on ?color=legacy (separable blur). */
    bloomLevels: number;
  };
  /**
   * WebGPU only: bytes of render targets / buffers the profiler tracks — an
   * estimate (drivers pad, compress and alias), useful for before/after diffs.
   */
  gpuMemory?: {
    textureBytes: number;
    bufferBytes: number;
    textures: Record<string, number>;
    /** Scene / G-buffer / depth / bloom plus whichever lazy targets are allocated. */
    postTargetBytes: number;
  };
  /** WebGPU only: the quality in effect and why (auto-quality.ts). */
  quality?: {
    preset: string;
    tier: string;
    level: number;
    renderScale: number;
    /** Display frame interval as far as it is known, ms (0 = not yet). */
    displayRefreshMs: number;
    reason: string;
  };
  /** WebGPU only: the frame graph (visualizer/frame-graph.ts) as of the last frame. */
  /** Field volume (ADR-0017): build state, resolution, sweeps, probe readout. */
  fieldVolume?: import('./visualizer/field-volume-drive').FieldVolumeInfo;
  frameGraph?: {
    /** Declared passes, in order. */
    passes: string[];
    /** Passes that encoded last frame. */
    ran: string[];
    /** Lazy target groups allocated now: msaa / ssr / taa / history / fxaa. */
    allocated: string[];
    /** Passes with GPU timestamps last frame (`?gpuTiming=1` + debug toggle). */
    timed: string[];
  };
  /** WebGPU only: pipeline compile tiers (visualizer/pipeline-tiers.ts). */
  pipelineTiers?: {
    /** msaa / ssr / taa / fxaa / shadow → idle | compiling | ready | failed. */
    states: Record<string, string>;
    /** ms from first use to ready, per tier (plus `boot`). */
    compileMs: Record<string, number>;
  };
  /** WebGPU only: render bundles (visualizer/render-bundles.ts). */
  renderBundles?: { names: string[]; records: number; replays: number };
  /** WebGPU only: the per-draw DeviceUniforms ring (visualizer/uniform-ring.ts). */
  uniformRing?: { slotsUsed: number; slotsTotal: number; writes: number };
  /** WebGPU only: whether last frame encoded the key-light shadow pass. */
  shadow?: { active: boolean; allocated: boolean; size: number };
}

/** Canvas readback returned by window.captureCanvasFrame() (both renderers; agent / e2e hooks). */
export interface CanvasFrameCapture {
  width: number;
  height: number;
  pixels: Uint8Array;
  format: string;
  origin: 'top-left' | 'bottom-left';
  view: string;
  renderer: string;
}

export interface CaptureCanvasFrameOptions {
  flush?: boolean;
  flipY?: boolean;
}

declare global {
  interface Window {
    segOperator: SEGOperatorState;
    segOperatorPanel?: SEGOperatorPanel;
    /** 2D schematic overlay singleton (seg-diagram-2d.ts). */
    segDiagram2D?: { setVisible?: (on: boolean) => void };
    telemetryHub: TelemetryHub;
    multiVisualizer?: MultiVisualizerWindowRef;
    currentRenderer?: string | null;
    /** Inline error boundary in index.html (#281): what the user is told when something fails. */
    segErrorBoundary?: {
      report(kind: 'chunk' | 'error', err: unknown, opts?: { fatal?: boolean; file?: string }): void;
      readonly entries: { kind: 'chunk' | 'error'; copy: string; count: number; detail: string }[];
      readonly fatal: boolean;
      dismiss(): void;
    };
    /** Boot probe result (WebGPU required path). See renderers/webgpu-probe.ts. */
    /** Field-volume debug hook (ADR-0017): info, GPU probe readback, panel state. */
    fieldVolume?: import('./visualizer/field-volume-drive').FieldVolumeDebug;
    webgpuProbe?: {
      ok: boolean;
      error: string | null;
      chromeVsEdge: string;
      browser?: { brand: string; version: string };
      adapter?: unknown;
      features?: string[];
      hasNavigatorGpu?: boolean;
    };
    setSEGLayout?: (preset: string) => void;
    setHeronLayout?: (preset: string) => void;
    /** Snap camera to a specific device in the multi-device overview (index.html inline handler). */
    focusDevice?: (deviceId: string) => void;
    /** Toggle a device's visibility in the multi-device overview (index.html inline handler). */
    toggleDevice?: (deviceId: string) => void;

    /** Focus a simulation mode / device view (main.js, keyboard shortcuts, tours). */
    setMode?(mode: string): void;
    /** Diagnostic snapshot (agent / e2e hooks), both renderers; the optional fields say which fills them. */
    getRendererInfo?(): RendererInfoSnapshot;
    /**
     * WebGPU only: every GPU error the session saw, counted — `uncaptured`
     * stays 0 in a healthy session (webgpu-init/gpu-errors.ts).
     */
    __gpuErrors?: import('./webgpu-init/gpu-errors').GpuErrorLog;
    /**
     * WebGPU-only debug / e2e hook: destroy the device as a flagged test loss so
     * the device-lost recovery path runs. Returns false when there is no live device.
     */
    simulateDeviceLost?(): boolean;
    /**
     * Canvas readback as RGBA8 (agent / e2e hooks). WebGL2 reads the
     * framebuffer; WebGPU renders one frame on demand and copies it in the
     * same task (visualizer/test-hooks.ts).
     */
    captureCanvasFrame?(opts?: CaptureCanvasFrameOptions): CanvasFrameCapture;

    setTransformerLeakage?: (enabled: boolean) => void;
    setHallCarrierType?: (carrier: 'semiconductor' | 'metal') => void;
    setLorentzFieldT?: (fieldT: number) => void;
    setFieldCoupling?: (enabled: boolean) => void;
    syncFieldCouplingUI?: () => void;
    setChargeCoupling?: (enabled: boolean) => void;
    syncChargeCouplingUI?: () => void;
    /** Link home-solar and e-scooter (ADR-0023; lazy chunk). `remember: false` leaves the stored preference alone. */
    setHomeMobility?: (enabled: boolean, opts?: { remember?: boolean }) => Promise<void>;
    /** Open the energy flows, ledger and challenge; links the benches first if they are not. */
    openHomeMobility?: () => Promise<void>;
    setSegFrameLevel?: (level: string) => void;
    setLightingLook?: (look: string) => void;
    setRenderer?: (name: string) => void;
    syncSEGLayoutUI?: () => void;
    syncHeronLayoutUI?: () => void;
    syncLayoutPanelsVisibility?: () => void;
    DEBUG_RENDERER?: string;
    sciUI?: { toggle: () => void; show?: () => void; hide?: () => void; isVisible?: boolean } | null;
    segTour?: SEGTourPlayer;
    vdgTour?: SEGTourPlayer;
    goToVdgStep?: (id: string) => void;
    lorentzTour?: SEGTourPlayer;
    startLorentzTour?: () => void;
    goToLorentzStep?: (id: string) => void;
    hallTour?: SEGTourPlayer;
    startHallTour?: () => void;
    goToHallStep?: (id: string) => void;
    transformerTour?: SEGTourPlayer;
    startTransformerTour?: () => void;
    goToTransformerStep?: (id: string) => void;
    kelvinTour?: SEGTourPlayer;
    startKelvinTour?: () => void;
    goToKelvinStep?: (id: string) => void;
    heronTour?: SEGTourPlayer;
    startHeronTour?: () => void;
    goToHeronStep?: (id: string) => void;
    pulseCoilTour?: SEGTourPlayer;
    startPulseCoilTour?: () => void;
    goToPulseCoilStep?: (id: string) => void;
    homopolarTour?: SEGTourPlayer;
    startHomopolarTour?: () => void;
    goToHomopolarStep?: (id: string) => void;
    halbachTour?: SEGTourPlayer;
    startHalbachTour?: () => void;
    goToHalbachStep?: (id: string) => void;
    peltierTour?: SEGTourPlayer;
    startPeltierTour?: () => void;
    goToPeltierStep?: (id: string) => void;
    mhdTour?: SEGTourPlayer;
    startMhdTour?: () => void;
    goToMhdStep?: (id: string) => void;
    maglevTour?: SEGTourPlayer;
    startMaglevTour?: () => void;
    goToMaglevStep?: (id: string) => void;
    solarTour?: SEGTourPlayer;
    startSolarTour?: () => void;
    goToSolarStep?: (id: string) => void;
    homeSolarTour?: SEGTourPlayer;
    startHomeSolarTour?: () => void;
    goToHomeSolarStep?: (id: string) => void;
    scooterTour?: SEGTourPlayer;
    startScooterTour?: () => void;
    goToScooterStep?: (id: string) => void;
    dropTubeTour?: SEGTourPlayer;
    startDropTubeTour?: () => void;
    goToDropTubeStep?: (id: string) => void;
    captureParticleSubset?: (opts?: { deviceId?: string; maxCount?: number }) => Promise<unknown>;
    captureOverviewCull?: () => Promise<unknown>;
    runSEGSpeedTest?: (speeds?: number[], durationMs?: number) => Promise<unknown>;
    exportTelemetryCsv?: () => { ok: boolean; error?: string; rows?: number };
    exportConfigJson?: () => void;
    startTelemetryRecording?: (sec?: number, hz?: number) => void;
    stopTelemetryRecording?: () => void;
    applyReplayFile?: (replay: unknown) => () => void;
    loadReplayFile?: (file: File) => Promise<unknown>;
    showReplayBar?: () => void;
    replayPlayer?: unknown;
    gpuChores?: {
      breadcrumb: () => {
        sessionApi: string;
        backend: string;
        killSwitch: boolean;
        adoptedDevice: boolean;
        lastOp: string | null;
        lastCount: number;
      };
    };
    exportBenchmarkPack?: () => unknown;
    startSEGTour?: () => Promise<void> | void;
    startVdgTour?: () => void;
    shareLabLink?: () => Promise<unknown>;
    /** LabConfig console / agent / embed API (src/config/lab-api.ts). */
    lab?: import('./config/lab-api').LabApi;

    /** URL / window overrides shared by WebGPU + WebGL2 (url-params). */
    SEG_PROTOTYPE_PRESET?: 'lab' | 'showroom';
    SEG_SSR_ENABLED?: boolean;
    SEG_TAA_ENABLED?: boolean;
    SEG_LAYOUT_PRESET?: string;

    /** Rewind timeline (src/timeline/), once its chunk has loaded — for e2e hooks. */
    labTimeline?: import('./timeline/timeline').Timeline;

    /** WASM physics bridge singleton (seg-physics-bridge). */
    segWasm?: unknown;
    /** WebGL2 fallback debug toggles (renderers/webgl2/debug-controls.js) for Playwright hooks. */
    webgl2Debug?: import('./renderers/webgl2/debug-controls.js').WebGL2DebugControls;

    /** Force-disable the SEG housing glTF prop (assets/gltf/prop-registry.ts). */
    GLTF_HOUSING?: boolean;
    /**
     * Heron layout preset the lab has actually resolved, published by
     * `LabSession` — `localStorage` can override `?heronLayout=` at boot, so
     * the query string is not on its own the answer. Read by
     * `parseHeronLayoutPreset()` and by the `heronVessels` CAD prop's gate.
     */
    HERON_LAYOUT_PRESET?: string;

    /** SEG component-label overlay singleton (seg-annotations.ts). */
    segAnnotations?: { setEnabled: (on: boolean) => void };
    /** Toggle the SEG component-label overlay (seg-annotations.ts). */
    toggleSEGAnnotations?: () => void;
    /** Toggle the SEG 2D schematic overlay (seg-diagram-2d.ts). */
    toggleSEGDiagram?: () => void;
    /** SEG frame/housing visibility override (seg-frame-model.ts); URL `?frame=` takes priority. */
    SEG_FRAME_LEVEL?: string;

    /** Hardware digital twin connect panel singleton (hardware-panel.ts). */
    hardwarePanel?: HardwarePanel;
    /** Exposed for console/e2e access after initHardwarePanel(). */
    HardwareBridge?: typeof HardwareBridge;

    /** WebGL2 FDTD CPU micro-grid heatmap (fdtd-heatmap-overlay.ts, ADR-0012). */
    fdtdHeatmapOverlay?: FdtdHeatmapOverlay;
    /** MHD velocity-profile card (mhd-profile-overlay.ts): Hartmann profile vs the B = 0 parabola. */
    mhdProfileOverlay?: MhdProfileOverlay;
    heronLiquidNote?: import('./heron-liquid-note').HeronLiquidNote;

    /** Lab sonification singleton (audio/lab-audio.ts); only live under `?audio=1`. */
    labAudio?: LabAudioHook;

    /** Showroom / Lab / Twin preset bundle (lab-mode.ts); null until one is chosen. */
    setLabMode?: (mode: 'showroom' | 'lab' | 'twin') => void;
    getLabMode?: () => 'showroom' | 'lab' | 'twin' | null;

    /**
     * Classroom recorder (classroom/recorder.ts, lazy): record the lab canvas
     * (+ audible lab audio) for `seconds` and resolve the video Blob — no
     * download. Rejects while another recording runs. docs/CLASSROOM.md.
     */
    recordBench?: (seconds?: number) => Promise<Blob>;
  }
}

export {};

// Analysis panel (#224 §4) — set by src/analysis/entry.ts installAnalysisEntry().
declare global {
  interface Window {
    /** Open the analysis panel (lazy chunk); ids: [main run, overlay run]. */
    openAnalysis?: (runIds?: string[]) => Promise<void>;
    /** Toggle the WebGPU performance panel (FPS, frame / GPU time, resources; Ctrl+Shift+D). No-op on WebGL2. */
    openDebugPanel?: () => Promise<void>;
    openGraphicsSettings?: () => Promise<void>;
    /** Measure every view at every fixed quality tier (src/benchmark/, lazy); resolves the report. */
    runBenchmark?: typeof import('./benchmark/runner').runBenchmark;
    /** Run store for experiment runners, console and e2e (src/analysis/run-store.ts). */
    analysisRuns?: {
      addRun: typeof import('./analysis/run-store').addRun;
      listRuns: typeof import('./analysis/run-store').listRuns;
      getRun: typeof import('./analysis/run-store').getRun;
      clearRuns: typeof import('./analysis/run-store').clearRuns;
    };
  }
}
