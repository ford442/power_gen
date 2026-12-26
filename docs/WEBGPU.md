# WebGPU device setup

Primary path: `src/webgpu-manager.ts` → `MultiDeviceVisualizer`.  
**Automatic WebGL2 fallback is disabled** — probe fail → hard-fail UI
(`src/renderers/webgpu-probe.ts`, `window.webgpuProbe`).  
WebGL2 stays in-tree for explicit `?renderer=webgl2` only (`docs/WEBGL2.md`).

The hard-fail card is **dismissible** (✕, Esc, backdrop click) so the static
About / Reference / Learning content stays readable; the sim stays off
(`body.webgpu-hard-fail`) and the header badge ("WebGPU unavailable") reopens
it. It offers an explicit **Use the simpler WebGL2 view** button (the only route to
WebGL2 — never automatic), troubleshooting tips, and the raw probe JSON behind
a collapsed *Details* toggle. While WebGL2 is active the header shows a
persistent **WebGL2 mode** badge (`#renderer-badge`, set from `exposeRenderer`).

While the card is open it is a real modal: Tab/Shift+Tab wrap inside it and the
page behind it is `inert`. After dismissal the left-panel controls, lab-mode
switch and canvas wrapper stay `inert` (unfocusable, dimmed) under a
"Simulation unavailable — …" note (`#sim-unavailable-note`), and the S/R/X
hotkeys are ignored (`disableSimulationControls` in `webgpu-probe.ts`).

## Boot probe (required)

| Step | Module |
|------|--------|
| Browser brand + `navigator.gpu` | `probeWebGPU()` |
| `requestAdapter` + adapter.info / features / limits | same |
| Ephemeral `requestDevice` then **destroy** | validates device path without leaving a second live device |
| Fail | `showWebGPUHardFail` — **no** `getContext('webgl2')` |

Long-lived device: only `WebGPUManager.init()` / multi-device visualizer.
gpu-chores adopts that device; it never requests one after a failed probe.

## Single long-lived device

| Who | Calls `requestAdapter`? |
|-----|-------------------------|
| Boot probe | Once (then optional ephemeral device destroyed) |
| `WebGPUManager.init()` | Once for the session device |
| `WebGPUManager.reinit()` (device-lost recovery) | **Yes, once per loss** — the old adapter was *consumed* by its first `requestDevice` (spec), so asking it again rejects with `OperationError`. Still one live device: the lost one is dead |
| `PerformanceProfiler` | **No** — receives `{ adapter, adapterInfo }` from the manager |
| gpu-chores | **No** — adopts session device only |
| Debug / GPU tier | Uses profiler’s cached `adapterInfo` |

Do not open a WebGL2 context to “rescue” multi-device after probe failure.

The device descriptor is labelled end to end, so validation errors name a real
object instead of `Device #1` / `Queue #1`:

```js
adapter.requestDevice({
  requiredFeatures, requiredLimits,
  label: 'seg-primary-device',
  defaultQueue: { label: 'seg-queue' }   // uncapturederror / DevTools attribution
})
```

## Canvas configuration

| Setting | Value | Why |
|---------|-------|-----|
| `format` | `getPreferredCanvasFormat()` (`bgra8unorm` / `rgba8unorm`); **`rgba16float`** with `?hdr=1` on an HDR display | Extended tone mapping only takes effect on a float canvas — on an 8-bit one `?hdr=1` did nothing before #223 |
| `alphaMode` | **`opaque`** | Full-viewport canvas; HTML overlays do not need canvas alpha (slight compositing win) |
| `colorSpace` | **`srgb`** default; **`display-p3`** if `?p3=1` | CI screenshots stay sRGB; P3 is opt-in for showroom metals |
| `toneMapping` | `{ mode: 'standard' }` default; `'extended'` if `?hdr=1` **and** `(dynamic-range: high)` (linear colour pipeline only) | SDR composite applies the filmic curve; with `extended` it skips it (`outputLinearHdr`) so the compositor is not double-tonemapped |
| `viewFormats` | preferred UNORM + its `-srgb` sibling | The linear pipeline's composite renders through the `-srgb` view (hardware sRGB encode) |
| `usage` | `RENDER_ATTACHMENT \| COPY_SRC` | Present + optional readback/screenshots |

Scene color is **not** the swapchain (`bloomSceneTexture`). Do **not** set MSAA on `configure()`. Offscreen `sampleCount` is `1` via `WebGPUManager.offscreenColorDescriptor()` for the base scene/G-buffer textures; the ADR-0005 WS2 showroom MSAA path (`high` tier + focus mode) uses separate `sampleCount: 4` textures with manual color `resolveTarget` + a manual depth resolve — see "4x MSAA" in `docs/LIGHTING_RIG.md`.

Override: `new WebGPUManager(canvas, { alphaMode: 'premultiplied' })` if a future UI needs canvas alpha.

### Canvas size

`canvasPixelSize()` (`webgpu-init/canvas.ts`) sizes the backing store, and every post target with it:

1. **Exact device pixels** from a `ResizeObserver` on the canvas with `box: 'device-pixel-content-box'`. `clientWidth × devicePixelRatio` can land a pixel off at fractional DPR (1.25 / 1.5), and the compositor then resamples the whole frame — a soft blur on every line. The observer also fires on a DPR change (window dragged to another monitor). Browsers without the box option (Safari) fall back to `clientWidth × dpr`.
2. **`?renderScale=0.5..1`** — render at a fraction of device pixels and let the browser upscale (classroom projectors, integrated GPUs). Clamped; anything else is 1. Without it, auto-quality may lower the scale to 0.6 on its own ([`PERFORMANCE.md`](./PERFORMANCE.md#auto-quality)).
3. **Clamped to `device.limits.maxTextureDimension2D`**, one factor for both axes so the aspect ratio is unchanged.

## Colour pipeline (`?color=`)

Resolved once at boot by `resolveColorTargets()` in `webgpu-init/color-pipeline.ts` — every scene pipeline is built against the scene format, so the mode cannot change without a reload. `getRendererInfo()` / the boot log (`[WebGPU] Canvas configured: … color= scene= output= bloom=`) report it.

| | `linear` (default) | `legacy` |
|---|---|---|
| Scene colour, 4× MSAA twin (TAA resolve and its history are always `rgba16float`) | **`rg11b10ufloat`** when `rg11b10ufloat-renderable` is enabled, else **`rgba16float`** — values above 1.0 survive into bloom and TAA | canvas format (8-bit UNORM; clips at 1.0) |
| Bloom | half-res **mip chain** (≤ 6 levels, 13-tap down / tent up) in the scene format | full-res extract → blur X → blur Y |
| Composite target | canvas **`-srgb` view** — the hardware applies the sRGB OETF; grain + vignette are graded in display space | canvas UNORM view, **no encode** (the pre-#223 output) |
| `?hdr=1` (HDR display) | `rgba16float` canvas, `toneMapping: 'extended'`, scene-referred linear (1.0 = SDR white), sRGB-encoded in the shader — a float canvas has no `-srgb` view but an `srgb`-tagged canvas still expects encoded values (WebGPU §3.11) | ignored (logged) |
| Look presets | `getLightingPreset(look, 'linear')`: light tints and sky dome decoded to linear, bloom threshold in scene-referred units — `docs/LIGHTING_RIG.md` → Colour pipeline | the pre-#223 values (also what WebGL2 uses) |
| glTF base colour (KTX2) | uploaded as the `-srgb` twin (`rgba8unorm-srgb`, `bc1-rgba-unorm-srgb`, …) so sampling decodes | UNORM, as before |

`legacy` is kept for one release as a side-by-side reference and is slated for removal after that.

## Adapter request (`featureLevel`)

`WebGPUManager.requestPreferredAdapter()` (shared with the boot probe):

1. `{ powerPreference, forceFallbackAdapter: false, featureLevel: 'core' }` — `powerPreference` is **`high-performance`** by default; `?gpuPower=low` (or `low-power`) requests `low-power` for tablet / projector carts (`gpuPowerPreference()` in `webgpu-init/adapter.ts`). The WebGL2 context honours the same param.
2. If `featureLevel` throws (older Chromium), one legacy `requestAdapter` without the key.
3. If core returns **null**, boot hard-fails. There is **no compatibility-mode retry**: the renderer needs vertex-stage storage buffers, `-srgb` canvas view formats and `textureLoad` on depth (`bloom-composite.wgsl`), none of which compatibility mode provides, so a compat device rendered a black canvas. The probe asks `compatibilityOnlyAdapter()` only to word the hard-fail message ("Only a WebGPU compatibility-mode adapter is available … Try ?renderer=webgl2").

This is **not** a second long-lived device. Probe still destroys its ephemeral device; the session still uses one `seg-primary-device`.

Fallback/software adapters (`adapter.info.isFallbackAdapter`, SwiftShader / llvmpipe / WARP) are recorded on `adapterInfo` and `window.webgpuProbe.adapter`. Profiler starts at **low** tier; SSR and IBL bake are skipped.

## Depth format

| Setting | Value | Why |
|---------|-------|-----|
| Default | **`depth24plus`** | Stencil unused; lower memory than `depth24plus-stencil8` |
| When SSR is on (and not fallback/software) | **`depth32float`** | Better ray-march precision |
| Pipelines | `visualizer.depthFormat` / `webgpu.depthFormat` | Single source of truth |
| Render pass | `WebGPUManager.depthStencilAttachment(view, { format })` | Depth ops only — **no** stencil load/store on depth-only formats |

Bloom still samples depth via `createView({ aspect: 'depth-only' })`.

## Optional features (never hard-required)

Negotiated in `WebGPUManager.negotiateFeatures()` when the adapter supports them:

| Feature | Status | When enabled | Notes |
|---------|--------|----------------|-------|
| `timestamp-query` | **used** | URL has `?gpuTiming=1` | Default **off**. Written via pass-descriptor `timestampWrites`, one begin/end pair per frame-graph pass (see GPU timing); the removed `GPUCommandEncoder.writeTimestamp` and `timestamp-query-inside-passes` are not used. Profiler keeps `timingEnabled = false` until the debug panel toggle. |
| `rg11b10ufloat-renderable` | **used** | Always if present | Linear colour pipeline: scene colour, its MSAA twin and the bloom mip chain (4 B/px instead of `rgba16float`'s 8). Legacy: the bloom extract/blur intermediates only. See **Colour pipeline**. |
| `texture-compression-bc` / `etc2` / `astc` | **used** | If the adapter supports them (skipped on fallback/software) | Requested at `requestDevice`. Stand GLB KTX2 albedo uploads BC1 / ASTC / ETC2 via `ktx2-gpu.ts` (a lazy chunk; the format is chosen in `texture-compression.ts`). F3 / `getRendererInfo().textureCompression` reports `bc` \| `etc2` \| `astc` \| `none`. |
| `float32-filterable` | **not requested** | — | No sampled `rgba32float` targets (scene / bloom are `rg11b10ufloat` or `rgba16float`; SSR is `rgba16float`). |
| `bgra8unorm-storage` | **not requested** | — | No compute pass writes the swapchain. |
| `shader-f16` / `subgroups` / `subgroups-f16` | **not requested** | — | No pass has an f16 or subgroup variant yet (FDTD fields and the IBL GGX bake are f32 / plain loops). Request only alongside the WGSL path that uses it, gated off `compatibility` and software adapters. |
| `timestamp-query-inside-passes` | **not requested** | — | Profiler scopes are pass-boundary only. |
| `float32-blendable` | **not requested** | — | No blended f32 target; the bloom upsample blends into `rg11b10ufloat` / `rgba16float`, both blendable in core. |

Missing features are skipped and logged; init does not fail.

## Preferred limits (soft)

`WebGPUManager.negotiateLimits()` requests a limit **only if** `adapter.limits[key] >= preferred`.
`PREFERRED_LIMITS` (`webgpu-init/adapter.ts`) is **empty**: every limit the renderer depends on fits the WebGPU core defaults, and asking for more than a pass uses only narrows the set of adapters that boot (#171).

| Limit | Core default | Renderer peak | Requested? |
|-------|-------------|---------------|-----------|
| `maxStorageBuffersPerShaderStage` | 8 | 5 (`mpmIo` C) | No — was 10 before #223, more than any layout used |
| `maxUniformBuffersPerShaderStage` | 12 | 4 (`segEnhanced` F) | No |
| `maxSampledTexturesPerShaderStage` | 16 | 5 (`bloomComposite` F) | No |
| `maxStorageTexturesPerShaderStage` | 4 | 1 (`ssr` C) | No |
| `maxComputeWorkgroupStorageSize`, `maxBufferSize`, `maxStorageBufferBindingSize`, `maxComputeInvocationsPerWorkgroup` | 16 KiB, 256 MiB, 128 MiB, 256 | ≤ default | No — the old preferred values *were* the defaults |
| `maxColorAttachmentBytesPerSample` | 32 | 10 (`rgba16float` scene + `rg8unorm` G-buffer) | *computed* — only if the scene targets ever exceed 32 B/sample |

`npm run check:bindings` asserts the per-stage peaks from `bind-group-schema.json` stay under the core defaults, so a layout that outgrows one fails CI instead of `createBindGroupLayout` on every adapter at boot. Raise a preferred value only together with the shader that needs it.

### `maxColorAttachmentBytesPerSample`

The scene pass attaches scene color (float on the linear colour pipeline,
canvas format on `?color=legacy`) **plus** the `rg8unorm`
metalness/roughness G-buffer (ADR-0005 WS2). `sceneColorAttachmentLimit()`
prices those targets with `colorAttachmentBytesPerSample()`
(`src/color-attachment-cost.ts`, the spec's align-then-add rule) and returns a
limit request **only if** the total exceeds the guaranteed 32 B/sample default:

| Targets | Cost | Requested? |
|---------|------|-----------|
| `bgra8unorm` + `rg8unorm` (`?color=legacy`) | 4 → align 2 → +2 = **6 B** | No — fits the default |
| `rg11b10ufloat` + `rg8unorm` (linear) | 8 → align 2 → +2 = **10 B** | No |
| `rgba16float` + `rg8unorm` (linear, no rg11b10) | 8 → align 2 → +2 = **10 B** | No |
| e.g. `rgba32float` + `rgba16float` | **24 B** | No |

So the key is currently never requested — in line with #171's "never ask for
what no pass uses". It exists so that widening a target raises the request
automatically instead of failing pipeline validation on the first frame.
`negotiateLimits()` still drops the key on an adapter that cannot meet it, so a
low-end adapter gets a device rather than a `requestDevice` rejection;
`_checkColorAttachmentBudget()` then logs an error at init if the granted
budget is genuinely short. `npm run check:post` asserts every attachable format
is priced and that the scene pass still fits.

Note this is a **per-sample** figure: 4x MSAA does not multiply it.

Current particle compute uses workgroup size **64** — well within defaults on shipping browsers.

## Device lifecycle

### `device.lost`

- Handler attached in `WebGPUManager._attachDeviceHooks`.
- `reason: 'destroyed'` follows only our own `device.destroy()` (page
  teardown); the manager does **not** recover from it. A real GPU reset
  reports `'unknown'`. `window.simulateDeviceLost()` destroys the device
  *flagged as a test*, so recovery runs — use it to exercise this path.
- `MultiDeviceVisualizer` sets `onDeviceLost` to `recoverFromDeviceLoss`
  (`src/visualizer/init-methods.ts`) — a **session re-init**, not a reload:
  1. `WebGPUManager.reinit()` calls `requestPreferredAdapter()` again, then
     re-runs feature/limit negotiation and `requestDevice` on the **new**
     adapter. Re-using the old adapter is a spec error: an adapter is
     consumed by its first successful `requestDevice`, so recovery used to
     always end at the reload overlay. ADR-0007 forbids a second *live*
     device, not a fresh adapter after loss. Canvas context is reconfigured
     and depth/global-uniform state is rebuilt.
  2. `MultiDeviceVisualizer._bootGpuState()` — the GPU half of `init()`
     (pipeline cache, integration/profiler, IBL, shared geometry, devices,
     energy pipes, overview cull, floor/sky, bloom/TAA/SSR/depth-resolve/
     anomaly-wall, material table) — re-runs on the new device. The
     one-time DOM/session wiring in `init()` itself (canvas pointer
     listeners, hardware panel, resize observer, mock-hardware connect)
     does **not** re-run, so it is never double-registered.
  3. `LabSession` (plant/telemetry/operator state) and the module-level
     plant singletons it reads (`segOperator`, `segWasm`) are never touched
     by GPU re-init, so the sim keeps running at its current RPM through
     the outage instead of resetting to 0.
  4. The render loop no-ops (via `_deviceRecovering`) from the moment
     `device.lost` fires until the rebuild finishes, then resumes on its
     own next `requestAnimationFrame` tick — no explicit restart needed.
- If `WebGPUManager.reinit()` fails (no adapter on re-request) or the GPU
  state rebuild throws, `_deviceRecovering` stays `true` and the classic
  full-screen “WebGPU device lost” + **Reload page** overlay
  (`showDeviceLostUI`) is shown — same UI as before, now a fallback rather
  than the only path.
- Manual guard against duplicate array pushes across a second boot:
  `setupEnergyPipes()` resets `this.energyPipes = []` before rebuilding
  (the historical direct-`init()`-only assumption no longer holds once
  `_bootGpuState()` can run twice). `setupIblPrefilter()`'s
  `iblResources`/`iblCompute` memo guards and the lazily-built `fdtdSlice`/
  `overviewCull` passes are explicitly reset to their "not yet built"
  sentinel by `recoverFromDeviceLoss` before `_bootGpuState()` runs, since
  those are the only setup steps in the chain that skip rebuilding when
  the field is already non-null.

**Manual test:** DevTools → Sensors / `chrome://gpu` GPU process kill, or:

```js
// After app load (WebGPU path only)
window.simulateDeviceLost();
// Expect the canvas to keep rendering (brief pause) at the same RPM —
// the device-lost overlay only appears if adapter re-request also fails.
// (A bare device.destroy() reports reason 'destroyed' and is treated as
// teardown — no recovery.)
```

### `uncapturederror`

- Logged as `[WebGPU] uncapturederror: …` (validation / OOM / internal).
- Optional `onUncapturedError` callback on `WebGPUManager` options.
- Counted in **`window.__gpuErrors`** (`src/webgpu-init/gpu-errors.ts`):
  `{ uncaptured, scoped, lost, messages }`. `uncaptured` stays 0 in a healthy
  session; `scoped` counts errors popped from a scope the app pushed itself
  (a probe with a fallback, e.g. the IBL storage-texture check); `lost`
  counts `device.lost`, the simulated one included. The log survives
  device-lost recovery. `getRendererInfo().gpuErrors` is a copy.

## Frame graph

`src/visualizer/frame-graph.ts` (a few hundred lines, no library — ADR-0003)
orders the WebGPU frame. `src/visualizer/render-encode.ts` is the pass list;
the bodies are in `render-passes.ts`. WebGL2 does not use it (ADR-0001).

```
compute → field-volume → heron-liquid → kelvin-liquid → mhd-slice → shadow → scene (1× | 4× MSAA) → depth-resolve → fluid-surface → ssr → scene-shade → taa → bloom → composite → fxaa → history
```

Each pass declares `reads` / `writes` (static or a function of the frame
context) and an `enabled` gate. The gates are evaluated once per frame in
`frameContext()`; a pass that bails returns `false` and clears its gate, so a
later pass's reads switch input (e.g. the composite reads `sceneColor` instead
of `taaColor`). A frame has `scene-shade` + `taa` or `fxaa`, never both, and
`depth-resolve` only with `?taa=0`: `docs/LIGHTING_RIG.md` → Anti-aliasing.

- **Order.** A read with no earlier writer this frame (and no `imported`
  declaration — only `history` is) throws `FrameGraphOrderError` in dev
  (`import.meta.env.DEV`). In production the pass is skipped with a one-time
  warning.
- **Lifetimes.** The MSAA set (4× scene colour + G-buffer, 4× depth, resolved
  depth), the SSR target, the TAA resolve target, the history and the image
  FXAA reads are allocated
  by `src/visualizer/post-targets.ts` the first frame a pass touches them and
  destroyed after `POST_TARGET_RELEASE_FRAMES` (120) frames without one. So mid
  tier and overview never allocate the TAA pair, and leaving the showroom view
  frees it within about two seconds. The MSAA colour pair adds
  `GPUTextureUsage.TRANSIENT_ATTACHMENT` where the implementation exposes it.
  Bind groups that would sample a released SSR / history target bind a 1×1
  placeholder instead; the composite only weights them when they ran. A resize
  or device loss destroys every canvas-sized lazy target, and the next frame
  reallocates what it uses. The shadow map is not canvas-sized: it survives a
  resize and follows the same 120-frame release.
- **History.** Copied only when TAA runs or motion blur has a non-zero mix
  (sim speed ≥ 7×). It has the format of what is copied — `rgba16float` under
  TAA, the scene's for motion blur alone — and is reallocated when that changes. A frame that skips the copy marks the history stale, and
  motion blur waits for one fresh copy before it blends.
- **Labels.** One debug group per pass on the `frame` encoder; every GPU pass,
  view and lazy texture is labelled.
- **Diagnostics.** `getRendererInfo().frameGraph` = `{ passes, ran, allocated,
  timed }`; `gpuMemory.postTargetBytes` sums the post-stack textures the
  profiler tracks (an estimate).

`npm run test:frame-graph` covers the order check, lifetimes and timestamp slots
on a mock encoder, then runs the real pass list on a mock host for every tier ×
view. It asserts which passes run and which lazy targets exist, that the first
showroom frame runs without the not-yet-compiled TAA / shadow tiers, and that
overview never compiles or encodes them.

- **Liquid** (ADR-0022). `heron-liquid` is the solver's compute passes and the
  `heronLiquid` lifetime (particles and two grids), in Heron focus only.
  `fluid-surface` is the screen-space surface over the resolved scene colour
  — it reads and writes `sceneColor`, so SSR, TAA and bloom see the liquid —
  with the `fluidSurface` lifetime (two depth targets, a thickness target, a
  scene copy), from the `medium` tier up. `kelvin-liquid` is the same solver
  on Kelvin's scene (lifetime `kelvinLiquid`, a 46 × 50 × 22 grid and 2048
  drops), in Kelvin focus only, drawn as particles. `mhd-slice` is the MHD
  duct's lattice-Boltzmann slice (lifetime `mhdSlice`, 256 × 40 cells, about
  1 MB), in MHD focus only; its panel is drawn in the scene pass. None of them
  exists in overview. `getRendererInfo().fluid` and `.kelvinLiquid` report them —
  [`FLUIDS.md`](./FLUIDS.md).
- **Field volume** (ADR-0017). `field-volume` is its own compute pass (so
  `?gpuTiming=1` times it apart from `compute`) writing the `fieldVolume`
  lifetime — the n³ texture plus line / particle buffers (≈ 3 MB at 64³,
  ≈ 17 MB at 128³), allocated the first focus frame at `medium`+ on a bench
  with a field row and released after the usual idle frames. Overview and
  `low` never allocate it. `getRendererInfo().fieldVolume` reports build
  state, n, sweeps and bytes; `window.fieldVolume.probeGpu()` reads the GPU
  probe back against the CPU reference.

## Clip depth

`MultiDeviceCamera` is shared, and writes each backend's own clip depth: 0..1
for WebGPU, −1..1 for WebGL2 (constructor argument `clipDepth`). Until the
anti-aliasing change WebGPU got the GL form too, so everything between 0.1 and
0.2 units from the eye was clipped. Passes that unproject with the camera's
matrices (SSR, TAA, the liquid surface, the field isosurface) do not care;
constants in raw depth units do — SSAO and contact shadow
(`common/screen-occlusion.wgsl`), `SSR_SKY_DEPTH`, and the near plane of the
overview cull. `scripts/tests/clip-depth.test.mjs` pins the convention.

## Key-light shadow map

One shadow map (#225 §4, `src/visualizer/shadow-map.ts`):

- **When.** `high` tier, focus view, the focused bench visible, and the
  `shadow` pipeline tier compiled. Overview never encodes the pass or compiles
  its pipelines. Other frames upload `enabled = 0` and the scene frame group
  binds a 1×1 placeholder.
- **What.** 2048² `depth32float` (16 MiB; 4096² / 64 MiB at `ultra`), allocated by the frame graph and
  released 120 unused frames later; tracked as `shadowMap` in
  `gpuMemory.postTargetBytes`.
- **Light.** Orthographic from the preset key light. `pbr-eval.wgsl` treats the
  key as directional (`normalize(key.position)`), so the map is fitted to a
  sphere around the focused bench along that direction
  (`fitKeyLightMatrix`). SEG's radius is the outer ring plus the stand and
  frame; other benches use their camera offset.
- **Casters.** The focused bench's opaque meshes: SEG rollers, plates / core,
  frame, stand, stator rings, CAD props, and every other bench's CAD props
  (the jumping-ring's Thomson ring included) plus its procedural mesh.
  Not particles, field lines, arcs or glow. Caster pipelines (`*_shadow`) are
  the scene's own vertex shaders with no fragment stage. The shadow pass binds
  a second frame group whose `Uniforms.viewProj` is the light's matrix.
- **Receivers.** `seg-enhanced-frag` (SEG meshes and every CAD prop) and
  `roller-frag` sample with 3×3 PCF over a comparison sampler (each tap is
  hardware 2×2 bilinear PCF), with a receiver bias and a normal offset scaled
  by the slope (`common/shadow-pcf.wgsl`). Only the key light's diffuse and
  specular terms are attenuated. `LightingConfig.shadowStrength` scales it.
- **WebGL2** has no shadow map (`intentionalGaps`: `key-light shadow map`).

`getRendererInfo().shadow` = `{ active, allocated, size }`.

## Uniforms, pipelines and bundles (#225 §3)

- **Uniform ring.** Per-draw `DeviceUniforms` live in one 256 B-slotted buffer
  bound with a dynamic offset (`visualizer/uniform-ring.ts`). Slots are stable
  per (device, part); devices repack them in place after physics and the frame
  makes one `writeBuffer` before submit. The global, lighting, sky, gauge,
  transformer and energy-pipe uploads reuse their staging arrays, so the frame
  loop allocates no `Float32Array` per draw. `getRendererInfo().uniformRing` =
  `{ slotsUsed, slotsTotal, writes }`.
- **Frame group.** `@group(0)` (camera, lighting, materials, IBL, shadow) is
  bound once per scene pass; draws set `@group(1)` only (`docs/BINDINGS.md`).
- **Async tiers.** Every pipeline is built with `create*PipelineAsync`. The
  boot set compiles in one `Promise.all`; MSAA, SSR, TAA, FXAA and shadow compile the
  first frame their gate would open and the feature stays off until they land
  (`visualizer/pipeline-tiers.ts`, `getRendererInfo().pipelineTiers`).
- **Render bundles.** Sky + grid (`env`), SEG's frame / stand / CAD housing
  (`static:seg`) and each focused bench's resident CAD props
  (`static:<id>`) are recorded once and replayed
  (`visualizer/render-bundles.ts`). They are re-recorded when a captured
  pipeline, buffer, frame group, view or MSAA state changes identity. Their
  uniforms change freely, because the ring slots they recorded are stable.
  Particles, rollers, coils, flux and the FDTD panel stay immediate.
  `getRendererInfo().renderBundles` = `{ names, records, replays }`.

## GPU timing

Timestamps go on pass descriptors, one pair per frame-graph pass: pass slot `i`
writes query `2i` at the beginning and `2i + 1` at the end
(`profiler.gpuTimestampTarget()`, 16 slots). A pass that records several GPU
passes (bloom) puts `begin` on its first and `end` on its last. The history
copy is not a pass and is not timed. `GPUCommandEncoder.writeTimestamp` was
removed from the spec; calling it is what used to blank the canvas.
`timestamp-query-inside-passes` is not requested. A non-increasing pair is
dropped rather than read as 0 ms. F3 lists milliseconds per pass under
**GPU Timing**; the headline number is first begin → last end.

1. Default: `timestamp-query` **not** requested → no query sets.
2. Profiling: load with `?gpuTiming=1` (reload required to re-request the feature).
3. In debug panel (F3), enable **GPU Timing** only after step 2.
4. Never auto-enable `profiler.timingEnabled` on init.

## Pipelines and bind groups

See **`docs/BINDINGS.md`**. Layouts live in `src/pipeline-layout-cache.ts`; devices do not call `layout: 'auto'`.
`npm run check:bindings` catches `@group` / `@binding` drift between every layout and its WGSL, before it surfaces as a runtime bind-group mismatch.

## How the GPU is tested

Four layers, cheapest first (ADR-0020). The first three run in
`npm run validate`; the last is its own CI job.

| Layer | Command | Runs on | Catches |
|---|---|---|---|
| WGSL parses | `npm run check:wgsl` | naga, no GPU | syntax / type errors; the Firefox / wgpu proxy |
| Layout ↔ WGSL | `npm run check:bindings`, `check:post` | Node, no GPU | binding numbers and kinds, CPU ↔ WGSL struct sizes |
| Pipelines compile, compute passes are right | `npm run test:pipelines`, `npm run test:gpu-golden` | **Dawn in Node** on a software Vulkan adapter | what only Tint + Dawn validation see; wrong numbers |
| The renderer runs | `npm run test:e2e:webgpu` | headed Chromium on SwiftShader | boot, draws, tiers, device loss; image baselines |

### Dawn in Node (`scripts/tests/gpu/`)

`scripts/lib/node-gpu.mjs` opens Dawn (the `webgpu` npm package — a
devDependency, banned from `src/` by ESLint) and takes the software adapter
(Lavapipe from `mesa-vulkan-drivers`, or SwiftShader) whenever there is one,
so a dev box and CI run the same rasteriser. `SEG_GPU_ADAPTER=default` uses
Dawn's default adapter instead. With no adapter both commands **skip with a
notice** that `validate` prints; `REQUIRE_GPU=1` (CI) makes that a failure.

**`test:pipelines`** builds the app's own `PipelineLayoutCache` on a device
requested exactly as `webgpu-manager.ts` requests it and calls every
`ensure*` factory with the real shader text, for five sessions (default
linear, linear without `rg11b10ufloat-renderable`, `?hdr=1`, an `rgba8unorm`
canvas, `?color=legacy`) × both depth formats × 1× and 4×: 54 pipelines per
combination (53 on legacy, which has one bloom pass fewer). It fails on a shader compile error, a pipeline Dawn rejects, a
validation error on a layout, an `ensure*` it does not call, or a pipeline
layout no pipeline uses. It also enforces #171's "never ask for what no pass
uses": every `OPTIONAL_DEVICE_FEATURES` entry must have a proven consumer,
and every `PREFERRED_LIMITS` key must be exceeded by a need measured from the
recorded layouts and pipelines (the device is created at core defaults, so a
compiled pipeline *is* the proof that the defaults suffice).

**`test:gpu-golden`** runs each compute pass and compares a readback with its
CPU twin. Tolerances are set on a software rasteriser (a real GPU may fuse
multiply-adds differently) and each file says how its number was measured.

| Pass | Reference | Bound | Measured (Lavapipe) |
|---|---|---|---|
| `fdtd-tmz-compute` | `FdtdTmzGrid` (`src/physics/fdtd-tmz.ts`), same 256² grid, sources, drive, materials | 1e-4 of peak after 200 steps | 6e-6 |
| `chores-reduce-f32` | `chores_reduce.cpp` — the shipped WASM on the same data, and the native fixture | 1e-5 relative; min / max exact | exact on the fixture |
| `seg-roller-compute` | `buildAllRollerInstances` (`src/seg-roller-model.ts`) | 1e-3 rad per second of scene time | 4e-5 rad at 1 s |
| `particle-compute` | invariants: finite, inside the 16-unit cull sphere, `phase` bit-preserved, LOD tail untouched — 16 modes × 5 times × plant states | — | farthest particle 11.5 |
| `ibl-prefilter-compute` | energy per layer vs the source environment; texel-for-texel vs the CPU bake | 4 % energy; 1 % of peak vs CPU | 3.2 % (24-tap roughness-1 layer); 8e-4 |
| `overview-cull-compute` | sphere / frustum test from camera parameters, in double | exact | exact, 5 cameras × 32 spheres |
| `mpm-p2g` / `mpm-grid` / `mpm-g2p` | `MpmCpu` (`src/fluids/mpm-cpu.ts`), same buffers and fixed-point scatter; plus physics: ρ·g·h, momentum, no i32 wrap, determinism | 32 counts on the grid after one substep; 2 % of a cell after 240; ρ·g·h within 5 % | 6 counts; 0.4 % of a cell; 0.5 % in the bulk |
| `mpm-emit` / `mpm-probe` / `mpm-export`, and the boundary in `mpm-grid` / `mpm-g2p` | `MpmCpu` with the same signed-distance field and emitter frames, particles matched by id | 3 % of a cell in a cup; 1 % of a cell and identical sets from two nozzles; a jet within 10 % of v²/2g | 0.1 % of a cell; 0.02 % of a cell, two GPU runs identical by id; 1.005 |
| the Heron scene (`golden-heron-liquid`) | the plant's exit speed → `v²/2g`, on three layout presets; particle books | jet top within 10 %; in the box = emitted − drained | 0.995 / 0.983 / 0.937; exact |
| the Kelvin scene (`golden-kelvin-liquid`): charge at the emitter, the conductors' field in `mpm-g2p`, per-sink counts in `mpm-probe` | `MpmCpu` on the same scene, drop for drop; the potentials the tip bore was chosen for | landed / missed within 6 drops of the CPU twin; over 97 % land at 50 kV, under 3 % at 68 kV | 356/0 vs 356/0, 126/228 vs 127/227, 0/350 vs 0/350 |
| `particle-compute` `posKelvin` (the stand-in train out of focus) | `kelvinStandInDrop` (`src/physics/kelvin-dropper.ts`) | 2e-3 units of an 8-unit fall; drops in flight = rate × fall time ± 2 | 9.5e-7 |
| `mhd-slice-lbm` / `mhd-slice-phi` (`golden-mhd-slice`, through the app's `MhdSliceSolver`) | the Hartmann profile and its mean speed; `MhdSliceCpu` (`src/fluids/mhd-slice-cpu.ts`) on the mid-plane; the plant's `B·ū·w` | profile L2 2 % at Ha = 0, 5, 20; mass 1e-5 per 1000 steps; velocity and potential 2e-4 of scale after 300 steps; open-circuit volts 3 % | 1e-5, 9e-5, 8e-4; 5e-6; 5e-5, 2e-5; 1.7 % |
| `fluid-splat` / `fluid-filter` / `fluid-composite` (render passes, through the app's `FluidSurfacePass`) | analytic sphere depth, disc and volume; `fluidFilterImage` (`src/fluids/fluid-surface.ts`); the cleared scene | front within 0.2 % of a radius; volume within 3 %; filter 2e-6 of the depth range; untouched pixels bit-identical | 0.0004 units; 0.999; 9e-9; exact |

Notes on two of them:

- The roller pass is closed-form kinematics of (time, plant ω, layout), not an
  integrator, so its twin is the CPU instance builder, not a plant golden. Its
  per-roller jitter seed is evaluated in f32 (`sin` of ~8600 at roller 67), so
  GPU and CPU roller angles drift apart by about 1.7e-4 rad per second.
  Deterministic on a given GPU; do not mix GPU and CPU roller positions late
  in a session.
- The IBL energy bound is 4 %, not 2 %: a GGX lobe preserves the mean only in
  the continuum, and at 24–32 Hammersley taps the quadrature is off by up to
  3.2 % — identically in the CPU bake.

### WebGPU e2e (`e2e/*.webgpu.js`, `playwright.webgpu.config.js`)

Headless Chromium gets no WebGPU adapter on a GPU-less machine (the device is
lost at the first present). Headed Chromium with
`--enable-unsafe-webgpu --enable-features=Vulkan --use-vulkan=swiftshader
--use-angle=swiftshader` does; `scripts/e2e-webgpu.mjs` wraps the run in
`xvfb-run` when there is no display. The specs run against `vite preview` of
a fresh build.

| Spec | Asserts |
|---|---|
| boot | default boot is WebGPU; `__gpuErrors.uncaptured === 0`; clean console |
| every bench | each of the 18 benches focused once at the `low` tier: no GPU error, and the pipelines it must draw with did draw |
| high tier | SEG focus runs shadow / scene-shade / TAA with no 4× target or pipeline; with TAA off, SEG and pulse-coil run MSAA / depth-resolve / FXAA / field volume / FDTD on their `_msaa4` and shadow pipelines |
| device loss | `window.simulateDeviceLost()` → frames resume, view kept, 0 validation errors (#221) |
| showroom | `?labMode=showroom&look=drama` encodes the bloom chain; overview allocates no shadow / MSAA targets even at `high` |

What the page gives a spec, instead of console text:

- `window.__gpuErrors` — see `uncapturederror` above.
- `window.getRendererInfo()` — `frames` (submitted since boot), `frameGraph`
  (`ran`, `allocated`), `pipelineTiers`, `shadow`.
- `window.captureCanvasFrame({ flipY })` — RGBA8 readback, same shape as the
  WebGL2 hook. A WebGPU canvas only holds a frame until it is presented, so
  the hook renders one frame on demand and copies it in the same task
  (`src/visualizer/test-hooks.ts`).
- `multiVisualizer.frozenTime = seconds | null` — hold scene time (dt = 0).

The draw probe (`e2e/webgpu-helpers.js` `installDrawProbe`) is test-side: it
wraps `setPipeline` / `draw*` / `dispatchWorkgroups` and records which
pipeline labels drew. A pipeline that silently became `null` raises no GPU
error — its draw is skipped — so "the transformer drew its flux ribbons" is
observed, not inferred (#252). Keep pipeline `label`s stable, or update
`MUST_DRAW` in `e2e/gpu.webgpu.js`.

### Image baselines (report-only)

`e2e/baselines.webgpu.js` captures six views — SEG focus in the three looks,
overview, transformer, heron — with `?seed=1&taa=0`, the `low` tier pinned,
scene time frozen at 8 s and the additive particle billboards left out (on a
software rasteriser they blanket the frame). Each is compared with pixelmatch
against `e2e/baselines/webgpu-swiftshader/<view>.png`; the same views on
WebGL2 against `e2e/baselines/webgl2-swiftshader/`. Run-to-run the captures
differ in under 0.1 % of pixels; the limits are 1 % (2 % for overview).

- **Report-only until the baselines have been stable on CI for two weeks**
  (landed 2026-11-22). A view over its limit is annotated on the test and
  listed in `test-results/webgpu-baselines/report.md`, which CI uploads with
  the actual and diff PNGs (artefact `webgpu-baseline-report`) and appends to
  the job summary. `BASELINE_GATE=1` makes it fail the job — set it in
  `validate.yml` when the two weeks are up.
- `npm run e2e:update-baselines` rewrites the PNGs from a local run. The
  baselines of record are the CI runner's: run **Validate** by hand with
  `update_baselines` ticked and commit the `webgpu-baselines` artefact.
- A baseline change needs the before / after image in the PR.
- These are SwiftShader frames at the `low` tier (no IBL, no SSR). They pin
  "what CI renders", not what a GPU shows.

## Related files

- `scripts/lib/node-gpu.mjs`, `scripts/lib/gpu-app.mjs`, `scripts/tests/gpu/` — Dawn-in-Node helper, the bundled app modules, `test:pipelines` + `test:gpu-golden`
- `e2e/webgpu-helpers.js`, `e2e/gpu.webgpu.js`, `e2e/baselines.webgpu.js` — WebGPU e2e and image baselines
- `src/webgpu-init/gpu-errors.ts`, `src/visualizer/test-hooks.ts` — `window.__gpuErrors`, WebGPU `captureCanvasFrame`
- `src/webgpu-manager.ts` — device lifetime (`init` / `reinit`), global uniforms; static helpers delegate to `src/webgpu-init/` (`adapter.ts` negotiation, `canvas.ts` configure + sizing, `color-pipeline.ts` scene / post / canvas formats, `device-lost.ts` hooks). Scene depth belongs to the post stack (`src/visualizer/scene-post-buffers.ts`) — the manager's own unused depth texture was removed in #223  
- `src/pipeline-layout-cache.ts` — explicit layouts + shared pipelines  
- `src/performance-profiler.ts` — timing + tier (consumes adapter info)  
- `src/debug-panel.ts` — GPU timing toggle  
- `src/visualizer/frame-graph.ts` — pass ordering, lazy-target lifetimes, timestamp slots  
- `src/visualizer/render-encode.ts` / `render-passes.ts` — the pass list and pass bodies  
- `src/visualizer/post-targets.ts` — lazily allocated MSAA / SSR / TAA / history / FXAA targets
- `src/visualizer/shadow-map.ts` / `frame-bindings.ts` — key-light shadow map, the scene + shadow frame groups
- `src/visualizer/uniform-ring.ts` / `pipeline-tiers.ts` / `render-bundles.ts` — per-draw uniform ring, lazy compile tiers, static bundles
- `src/visualizer/scene-post-buffers.ts` — always-on scene / G-buffer / depth / bloom targets, bind-group rebuilds  
- `src/device-pipeline-manager.ts` — attaches shared pipelines per device  
