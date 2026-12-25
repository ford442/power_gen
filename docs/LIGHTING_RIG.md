# SEG Lighting & Post-Processing

Studio-quality lighting and a full-screen post pipeline for the WebGPU path, with a simplified 3-point + IBL fallback in WebGL2.

## Lighting looks

Presets live in `src/seg-lighting-presets.ts`:

| Look | Use case | Sky | Key character |
|------|----------|-----|---------------|
| `studio` (default) | Product shots, documentation | Neutral grey sweep | Warm key, soft fill, moderate bloom |
| `lab` | Bright technical demo | Even white-grey | High key, low vignette |
| `drama` | Cinematic / overdrive | Deep space | Strong rim, high bloom, heavy vignette |

Toggle via URL: `?look=studio`, `?look=lab`, `?look=drama`

Runtime: `setLightingLook('lab')` or debug panel **Lighting look** dropdown.

Exposure and bloom strength sliders in the debug panel adjust `postExposure` and `postBloomStrength` without changing the preset.

A look also sets how a simulated liquid takes light (`FLUID_LOOK_OPTICS`,
`src/fluids/fluid-surface.ts`): its absorption per metre, the colour it
scatters back and its surface roughness. `studio` is a blue-tinted liquid,
`lab` a clearer one with a sharper surface, `drama` a deeper one with a softer
highlight. It is a dye's absorption, not water's — see
[`FLUIDS.md`](./FLUIDS.md) → The surface.

## 3-point + IBL rig

Each preset defines key / fill / rim / ground lights uploaded to `lightingUniformBuffer` (192 bytes) every frame. PBR evaluation is in `src/shaders/generators/pbr-wgsl-chunks.js`:

- Cook-Torrance GGX specular (anisotropic on rollers)
- **Prefiltered GGX split-sum IBL** (`evaluateIBL`) — see below
- Rim term from view-dependent Fresnel
- `shadowStrength` modulates crevice ambient and IBL occlusion, and is the
  strength of the key-light shadow map (below)

### Key-light shadow map (WebGPU, `high` tier, focus only)

One 2048² (`ultra`: 4096²) `depth32float` map from the preset **key** light (#225 §4,
`src/visualizer/shadow-map.ts`). The key is directional here
(`normalize(key.position)` in `pbr-eval.wgsl`), so the map is an orthographic
fit around the focused bench. Fill, rim and ground stay unshadowed; the
ambient / IBL occlusion above is unchanged.

- **Receivers:** `seg-enhanced-frag` (SEG plates, rollers, frame, stand, every
  CAD prop) and `roller-frag` (fallback and non-SEG procedural meshes). The
  visibility from 3×3 PCF (`common/shadow-pcf.wgsl`) multiplies only the key's
  diffuse and specular terms (`evaluatePBR(..., keyVis)`), mixed by
  `shadowStrength`: `vis = mix(1, pcf, shadowStrength)`.
- **Casters:** rollers, plates / core, frame, stand, stator rings, CAD props,
  the Thomson ring (part of the jumping-ring bench's mesh). Not particles,
  lines, arcs or glow.
- **Bias:** slope-scaled raster bias on the casters, plus a receiver bias and a
  normal offset that grows at grazing angles.
- **Key direction:** `roller-frag` and `seg-enhanced-frag` both shade the
  key from `normalize(lighting.key.posOrDir)` (frame binding 5), the same
  direction the shadow map is fitted along, so shading and shadow agree on
  every preset.
- Off in overview, below `high`, and on WebGL2. While it is off, receivers see
  `enabled = 0` and sample a 1×1 placeholder.

### Prefiltered environment (ADR-0005 WS2)

The active preset is baked into an octahedral `rgba16float` **2D array
texture** at startup (segEnhanced bindings 7–8):

| Layer | Contents |
|-------|----------|
| `0 … IBL_SPEC_LEVELS-1` | GGX-prefiltered radiance, roughness `i/(n-1)` |
| `IBL_SPEC_LEVELS` | Cosine-convolved irradiance (`E/π`) |

- Defaults: `IBL_TEX_SIZE = 64`, `IBL_SPEC_LEVELS = 6` → 7 layers, **224 KB**.
  Small enough to be **always-on**; it is not quality-gated.
- The split-sum's DFG term is Lazarov's analytic fit (`envBRDFApprox`), so there
  is no BRDF LUT texture.
- **The bake runs as a compute pass** (`passes/ibl-prefilter-compute.wgsl`,
  host in `src/ibl-prefilter-gpu.ts`): one dispatch per layer, writing the array
  texture in place through a `texture_storage_2d_array` view. The main thread
  pays only the encode (well under a millisecond); the GGX importance-sampling
  itself is GPU work that overlaps the frame loop.
- **CPU fallback**: `prefilterEnvironment()` in `src/ibl-prefilter.ts` is the
  same algorithm in JS, still **memoised per look**, and costs ~270 ms of
  main-thread time the first time each look is used. It takes over whenever the
  compute pipeline or the texture's `STORAGE_BINDING` usage is rejected.
  Software/fallback adapters skip IBL altogether before either path runs.
  `envRadiance()` is duplicated in TS and WGSL, so the two can drift silently
  while both stay valid. `npm run check:post` compares the **shaping constants
  and the softbox lobe tuples only** — it cannot run WGSL, so it will not catch
  a structural change (a reordered term, a different sample loop). The two were
  measured to agree to within `rgba16float` quantisation by re-simulating the
  shader offline against the CPU bake; keeping them so is a matter of code
  review and real-hardware checks, not of that script passing.
- Either way `setLightingLook()` re-bakes into the same texture, so no bind
  group is rebuilt.
- Constants are duplicated in `pbr-eval.wgsl`; `assertIblShaderContract()` (and
  `npm run check:post`) fail on drift.
- `LightingConfig.iblLevels` is `0` until the bake is uploaded — `pbr-eval.wgsl`
  then falls back to the previous analytic `approximateIBL` polynomial, which is
  retained for exactly that purpose.
- `IBL_DIFFUSE_SCALE` (0.45) holds the previous exposure calibration: the old
  polynomial folded no albedo into its irradiance term, so the honest
  `E · albedo` result is scaled to keep the looks matching their references.

## Post-processing pipeline (WebGPU)

Scene renders to a linear float offscreen target (`bloomSceneTexture`, label
`scene-color`; format per the colour pipeline below). Passes:

0. **Liquid surface** (medium tier up, a bench with a liquid in focus) —
   `passes/fluid-*.wgsl`, composited into the scene colour before everything
   below, so TAA, SSR and bloom see it ([`FLUIDS.md`](./FLUIDS.md) → The surface)
0. **SSR** (compute, high/ultra tier only) — `passes/ssr-compute.wgsl`
0. **Scene shade + TAA resolve** (high/ultra tier, focus mode only) —
   `passes/scene-shade.wgsl`, `passes/taa-resolve.wgsl` ([Anti-aliasing](#anti-aliasing))
1. **Bloom** — a mip chain on the default linear path, the old separable blur
   on `?color=legacy`:
   - **Prefilter** (`bloom-downsample.wgsl` `prefilter`) — scene (or TAA
     resolve) → mip 0 at half resolution: 13-tap Jimenez downsample with a
     Karis average (fireflies cannot dominate), then the soft-knee threshold
     with **corona boost** (green/cyan plasma weighted higher than bare metal
     specular).
   - **Downsample** (`downsample`) — 13 taps per level, down to ~6 levels
     (`BLOOM_CHAIN_MAX_LEVELS`; stops at a 4 px edge).
   - **Upsample** (`bloom-upsample.wgsl`) — 3×3 tent from the smallest level
     back up, additively blended onto each larger mip, so mip 0 ends holding
     the sum of every level.
   - Legacy: **Extract** (threshold + corona boost) then **Blur H / V**
     (5-tap Gaussian) at full resolution.
2. **Composite** — scene + SSR + bloom + **filmic tonemap** (SDR) or **linear HDR** (`?hdr=1` + HDR display) + vignette + film grain
3. **FXAA** (frames without TAA) — `passes/fxaa.wgsl`, composite → canvas

Host: `src/visualizer/bloom-chain.ts` owns the chain texture (one `texture_2d`
with a mip per level), per-mip views, and a 256-byte-strided `BloomLevel`
uniform slot per pass (`common/bloom-level.wgsl`: src / dst texel, tent radius).
`npm run check:post` asserts the struct size, the stride and the level sizes.

Every full-screen pass (scene shade, TAA, legacy extract / blur, composite, FXAA) shares
`passes/bloom-vert.wgsl`, whose `uv` is **texture space** — (0,0) top-left,
v down — so sampling an input at `uv` writes it back unflipped. Until #223 it
emitted `pos * 0.5 + 0.5`, which flipped the image once per pass: the
composite came out upside down whenever TAA was off, TAA's history was
registered against a flipped copy, and the legacy bloom was mirrored against
the scene. The mip-chain passes derive UVs from `@builtin(position)` instead.

### Colour pipeline (`?color=`, #223)

| | `linear` (default) | `legacy` (one release) |
|---|---|---|
| Scene / MSAA | `rg11b10ufloat` (else `rgba16float`) | canvas format (8-bit) |
| TAA resolve / its history | `rgba16float` | `rgba16float` |
| Bloom | mip chain in the scene format | extract + separable blur |
| Composite output | canvas `-srgb` view — hardware sRGB encode | canvas format, no encode |
| Authored colours | decoded sRGB → linear (sky, light tints, material table, device base colours, glTF tints) | used as-is |
| Presets | `LINEAR_RETUNE` merged over each look | original values |

Formats are resolved once at boot in `src/webgpu-init/color-pipeline.ts` and
exposed as `getRendererInfo().colorPipeline`. `BloomParams.outputTransfer` tells
the composite which encode applies: `0` legacy, `1` the `-srgb` view encodes,
`2` the shader encodes (the `?hdr=1` float canvas, which has no `-srgb` view but
still expects sRGB-encoded values — WebGPU textures are not colour-managed).
The legacy path keeps the pre-#223 formats, passes, presets and composite
branch; anti-aliasing is shared by both.

**Bloom threshold is scene-referred.** On the linear path `threshold` /
`knee` are in the same linear units the lit shaders write, *before* exposure:
`1.0` is a diffuse white surface under the key light, so only highlights,
plasma and emissive corona — values that can only exist in a float target —
bloom. The legacy path keeps its display-referred 0–1 threshold.

Known gaps: colour literals baked into WGSL (some particle / energy-pipe
tints) are not decoded and read slightly brighter on the linear path; WebGL2
is unchanged (`docs/WEBGL2.md`).

Composite also applies:

- **SSAO** — 6-tap depth comparison (cheap screen-space AO)
- **SSR** — screen-space reflections, added *after* the AO term (see below)
- **Contact shadows** — depth-gradient creases + ground-plane darkening
- **Motion blur** — mix with previous frame at high overdrive speed
- **Chromatic aberration** — scales with energy level

Mesh shaders output **linear HDR** (no per-object tonemap); tonemapping happens once in composite.

### Filmic tonemap + exposure

- Curve: ACES fitted (Narkowicz) with a soft shoulder (`filmicTonemap` in `bloom-composite.wgsl`) to reduce hard clip on SEG metals / corona.
- **Exposure** comes from the active lighting preset (`studio` / `lab` / `drama` → `post.exposure`) via `packPostUniforms()`, overridable by the debug **Exposure** slider (`postExposure`).
- Applied **before** the filmic curve: `combined *= exposure`.
- **HDR canvas:** when `?hdr=1` and `(dynamic-range: high)`, the canvas is `rgba16float` with `toneMapping: { mode: 'extended' }`, `BloomParams.outputLinearHdr` is 1 and composite **skips** ACES / clamp-to-1 so the browser compositor is not double-tonemapped; it applies the extended (sign-mirrored) sRGB OETF itself. Default SDR / CI screenshots stay on `standard` + ACES. `?hdr=1` is ignored on `?color=legacy`.

### Quality gates (auto-quality ↔ post cost)

`qualityTier` from `PerformanceProfiler` maps to multipliers in
`src/post-processing-config.ts` (`POST_QUALITY_GATES` → `getPostQualityGates`):

| Tier | Bloom | SSAO | Contact shadow | Motion blur | SSR | TAA | FXAA |
|------|--------------------|------|----------------|-------------|-----|-----|-----|
| `ultra` | on | 100% | 100% | 100% | on | on | without TAA |
| `high` | on | 100% | 100% | 100% | on | on | without TAA |
| `medium` | on | 70% | 85% | 70% | **off** | **off** | on |
| `low` | on | 30% | 55% | **off** | **off** | **off** | on |
| `critical` | **skipped** | **off** | 35% | **off** | **off** | **off** | **off** |

TAA additionally requires **focus mode** (off in overview), unless `?taa=0`
disables it; FXAA smooths every frame TAA does not — see
[Anti-aliasing](#anti-aliasing). The prefiltered IBL chain is **not** in this table — it is always on.

### Anti-aliasing

One method per frame, never two:

| Frame | Method | Passes |
|-------|--------|--------|
| Focus, `high` / `ultra` | **TAA** over a jittered scene | `scene-shade` → `taa` |
| Everything else down to `low`: overview at any tier, focus at `medium` / `low`, `?taa=0`, and the frames while the TAA pipelines compile | **FXAA** on the finished image | `composite` → `fxaa` |
| `critical` | none | — |

`?taa=0` and `?fxaa=0` are the kill switches (`window.SEG_TAA_ENABLED = false`
does the former from a console). The performance panel (Ctrl+Shift+D) shows
which one ran; `getRendererInfo().frameGraph.ran` lists the passes. Neither
exists on WebGL2, which has the driver's MSAA (`docs/WEBGL2.md`).

![Crops without and with each method](./images/anti-aliasing.png)

*3× crops from SwiftShader. Top two rows: no AA against FXAA. Bottom two: the
earlier MSAA + unjittered TAA against jittered TAA, still and spinning.*

**Jitter** (`src/visualizer/taa-jitter.ts`). While TAA runs, the scene is drawn
with the projection moved by a different fraction of a pixel every frame: 16
points of the Halton (2,3) sequence, recentred so the cycle averages to no
shift. Only the bytes the scene pass reads change (`host.rasterViewProj`, written
over the global uniform's view-projection before the submit; the liquid surface
rasterises with it too). `MultiDeviceCamera` never sees the jitter, so
reprojection, culling, picking, annotations and the shadow fit stay on the true
matrices.

**Shade first** (`passes/scene-shade.wgsl`). SSAO, contact shadow and SSR are
computed from the jittered depth. Left in the composite they would shimmer on
top of a resolved image, so on TAA frames this pass multiplies / adds them into
the scene colour and the composite skips them (`BloomParams.preShaded`). Bloom
therefore sees them on those frames. The contact term's constant part
(`contactFloor`, up to −35 %) stays in the composite, so bloom thresholds the
same scene brightness either way.

**Resolve** (`passes/taa-resolve.wgsl`), after the shade pass and before bloom:

- **Reprojection** from depth and last frame's view-projection
  (`_taaPrevViewProj`), using the nearest depth in the 3×3 neighbourhood so an
  edge pixel follows the object in front whichever side the jitter put it on.
  There is no velocity buffer.
- **History** is `prevSceneTexture`, a copy of the last resolved frame, read
  through a Catmull-Rom filter so orbiting does not blur it. Both are
  `rgba16float`: in `rg11b10ufloat` the last steps of the blend round to zero
  and a still edge stops at twice the error.
- **Colour box**: history is clipped to mean ± 1.25 σ of the 3×3 neighbourhood
  (and to its min / max), in tonemapped YCoCg. This is what stops rollers and
  additive particles, which have no velocity, from trailing.
- **Rejection**: history that had to be clipped by more than a tenth of the box
  loses weight, down to none at half of it. The dead zone matters: without it
  the jitter alone rejects history at high-contrast edges and they shimmer.
- **Weight** `TAA_HISTORY_WEIGHT = 0.92`.
- **Reset** (`_resetTaaHistory()`) on mode switch, SEG layout preset, lighting
  look, and any resize that reallocates the targets. A reset frame returns the
  current frame untouched, so there is no ghosting across the transition.

The numbers were chosen on recorded frames of the SEG at `high` (720 × 386,
SwiftShader), against 32× supersampled references of the same instants. RMS
error in 8-bit display units; *rollers* is the pixels whose surface moved;
*swing* is the mean min-to-max change of a pixel over a jitter cycle:

| | Still, edges | Still, swing | Spinning, all | Spinning, rollers |
|---|---|---|---|---|
| No AA | 6.27 | — | 3.08 | 4.56 |
| MSAA 4× alone | 4.50 | — | 2.23 | 2.72 |
| Before (0.9, no jitter, MSAA 4×) | 4.50 | 0.01 | 6.15 | 15.69 |
| Jitter with the old clamp and format | 3.76 | 1.10 | — | — |
| **Shipped**: 1.25 σ, 0.92 | **3.10** | 0.95 | 5.98 | **13.87** |
| 1.1 σ, no dead zone | 3.30 | 1.06 | 5.32 | 11.82 |
| 1.1 σ, no dead zone, + MSAA 4× | 4.93 | 0.77 | 5.59 | 11.73 |

Anything that keeps history lags behind what moves, so no TAA row reaches the
no-AA rows on spinning pixels; the requirement is to lag less than before. The
1.1 σ row lags least but swings a hard still edge by half as much again
(`test:gpu-golden` → `golden-aa` holds that number).

**FXAA** (`passes/fxaa.wgsl`) is FXAA 3.11 "quality" with a ten-step edge walk.
The composite writes display-encoded colour into `fxaa-source` (canvas format)
and FXAA writes the canvas. The absolute threshold (0.0625) is above the
strongest film grain, and sub-pixel smoothing is at half strength to keep 1 px
field lines. On the overview it takes the RMS edge error against the same kind
of reference from 8.12 to 6.21.

**MSAA** runs only when `?taa=0` switches TAA off at `high` + focus. Under
jittered TAA it added nothing (last row above: four coverage samples a frame
against sixteen over a cycle) and cost ≈87 MB at 1080p plus a second set of
scene pipelines — see [4× MSAA](#4x-msaa-with-taa0-only).

GPU time per pass, medians of `?gpuTiming=1` at 720 × 386 (SEG focus, `high`).
**SwiftShader, a software rasteriser**: read the ratios, not the milliseconds.
Hardware MSAA is cheaper than this; nothing here was timed on a real GPU.

| ms | Scene | AA passes | Frame |
|---|---|---|---|
| No AA | 695 | — | 890 |
| FXAA | 728 | `fxaa` 8 | 934 |
| TAA | 707 | `scene-shade` 18, `taa` 45 | 965 |
| MSAA 4× | 1344 | `depth-resolve` 2 | 1546 |

The scene pass alone varies by about 5 % between runs. In overview at `low`
FXAA takes 10 ms of a 712 ms frame.

`packPostUniforms({ qualityGates })` scales strengths. When `bloom: 0`, the render
loop skips the bloom passes (composite still runs for exposure / filmic).
Debug panel shows **Post Quality** summary next to the quality tier.

| Gate | Rule |
|------|------|
| Feature negotiate | Scene + bloom in `rg11b10ufloat` when `rg11b10ufloat-renderable` is present, else `rgba16float` (legacy: canvas format, bloom `rg11b10ufloat` when available) |
| Auto-quality | Particles / mesh LOD first; **post cost follows** via the table above (ADR-0005) |
| WebGL2 | No bloom chain — mild Reinhard + vignette in mesh shaders only (`docs/WEBGL2.md`) |
| Offline | `npm run check:wgsl` must pass on extracted bloom generators |
| Look presets | Changing `BloomParams` layout requires updating `packPostUniforms`, WGSL struct, and this doc together |

See also **Post stack** notes in [`SHADERS.md`](./SHADERS.md).

## Uniform layouts

### LightingConfig (binding 5, lit passes)

See prior sections in this doc — 48 floats CPU / WGSL `LightData` × 4 + ambient + envMapStrength + shadowStrength.

### BloomParams (96 bytes)

| Index | Field |
|-------|-------|
| 0–1 | texelSize |
| 2–3 | threshold, knee |
| 4–5 | strength, radius |
| 6 | power (energy) |
| 7–9 | grain, aberration, vignette |
| 10 | motionBlur |
| 11 | exposure |
| 12 | coronaBoost |
| 13 | ssaoStrength |
| 14 | contactShadow |
| 15 | skyMode |
| 16 | ssrStrength |
| 17 | outputLinearHdr (1 = linear HDR for canvas `extended`) |
| 18 | bloomChainScale (0 = legacy separable blur; else 1 / chain levels) |
| 19 | outputTransfer (0 legacy, 1 `-srgb` view encodes, 2 shader encodes — also on FXAA frames) |
| 20 | preShaded (1 = SSAO, contact shadow and SSR are already in the scene colour: TAA frames) |
| 21–23 | padding |

Packed by `packPostUniforms()` in `seg-lighting-presets.ts`. The struct lives
in `common/bloom-params.wgsl`; `npm run check:post` asserts it matches the
packer's float count and the field indices above.

## Screen-space reflections (WebGPU, high/ultra only)

`src/shaders/passes/ssr-compute.wgsl` runs after the scene pass:

- Reconstructs view-space position and normal from the existing depth buffer,
  then marches the reflected ray with a geometrically growing step and a
  5-step binary refine on hit.
- Writes premultiplied reflection colour + confidence into a **half-resolution**
  `rgba16float` storage texture, which the composite adds after its AO term —
  or `scene-shade` does, on TAA frames, so the resolve steadies it.
- `SsrParams` uploads the camera's own projection and its inverse
  (`MultiDeviceCamera.getProjMatrix` / `invertMatrix`) so depth is unprojected
  exactly the way the scene pass projected it.
- **Metalness/roughness G-buffer (ADR-0005 WS2):** the scene render pass has a
  second color attachment — `rg8unorm`, full canvas resolution, r=metallic
  g=roughness — written only by `seg-enhanced-frag.wgsl` and `roller-frag.wgsl`
  (chrome/nickel rollers, and the CAD housing/frame, which is drawn with the
  same segEnhanced pipeline). Every other pipeline in the scene pass declares
  `MATERIAL_GBUFFER_NO_WRITE` (`rg8unorm`, `writeMask: 0`) as its second
  target, so its pixels keep the pass's clear value (metallic=0,
  roughness=1 — "non-metal") by default. It must not be `null`: a null target
  is incompatible with a pass that has an attachment in that slot, and the
  validation error invalidates the whole scene command buffer (black canvas). `ssr-compute.wgsl` samples this at
  binding 5, at the *reflecting* pixel's own UV, and weights each reflection by
  `hitConfidence * fresnel * metallic * (1 - roughness)^2` — a painted/plastic
  surface (near-zero metalness) now contributes ~0 regardless of viewing
  angle, replacing the previous Fresnel-only approximation. Memory: `rg8unorm`
  at 2 bytes/px is **≈3.96 MB at 1080p** (1920×1080) and **≈15.82 MB at 4K**
  (3840×2160), on top of the existing scene-color/depth/SSR textures.

### 4x MSAA (with `?taa=0` only)

Gated on `qualityTier === 'high'`, focus mode, and TAA switched off. It was the
showroom's edge anti-aliasing until TAA got its jitter (see
[Anti-aliasing](#anti-aliasing)); it stays as the fallback for anyone who turns
TAA off, together with FXAA.

WebGPU resolves multisampled **color** attachments automatically via
`resolveTarget`, but has no equivalent for depth. When MSAA is active:

- The scene color and metalness/roughness G-buffer render into 4x-sample
  textures and resolve automatically into the existing single-sample
  `bloomSceneTexture` / `materialGBufferTexture` — bloom and SSR never know
  MSAA happened for those two.
- Depth is manually resolved: `passes/depth-resolve.wgsl`, a fullscreen
  triangle, runs right after the scene pass and writes sample 0 of the 4x
  depth buffer into `depthResolvedTexture` via `@builtin(frag_depth)`. SSR
  and bloom-composite bind that (via `ssrBindGroupResolved` /
  `bloomCompositeBindGroupResolved`) instead of the regular depth texture on
  MSAA frames.
- Every render pipeline drawn in the scene pass (sky, grid, all device
  meshes, anomaly walls, energy pipes) has a second, otherwise-identical
  `GPURenderPipeline` compiled with `multisample.count: 4` — `multisample` is
  baked into a pipeline at creation, so this can't be a runtime toggle on one
  pipeline object. The 4× set is the `msaa` tier in
  `visualizer/pipeline-tiers.ts`: compiled the first frame MSAA is wanted, with
  the scene at 1× until it lands. `DevicePipelineManager.applyMsaaState()`
  swaps the active reference once per frame (cheap — no GPU work).
- Debug panel (`src/debug-panel.ts`) shows `MSAA: 4x` / `1x (off)` next to
  the FPS readout.

**Memory** — allocated by `visualizer/post-targets.ts` the first MSAA frame and
released 120 frames after the last:

| Texture | Format | Bytes/px | 1080p | 4K |
|---|---|---|---|---|
| `sceneMsaaTexture` | scene format, 4x | 16 | ≈31.6 MB | ≈126.6 MB |
| `materialGBufferMsaaTexture` | `rg8unorm`, 4x | 8 | ≈15.8 MB | ≈63.3 MB |
| `depthMsaaTexture` | depth format, 4x | 16 | ≈31.6 MB | ≈126.6 MB |
| `depthResolvedTexture` | depth format, 1x | 4 | ≈7.9 MB | ≈31.7 MB |
| **Total extra** | | | **≈87 MB** | **≈348 MB** |

### Disabling SSR

| Control | Effect |
|---------|--------|
| `?ssr=0` (or `off` / `false` / `no`) | Off at **any** tier; parsed by `parseSsrEnabled` in `renderers/shared/url-params.ts` |
| `window.SEG_SSR_ENABLED = false` | Same, for agent / console use |
| Tier `medium` and below | Compute pass not dispatched, `ssrStrength` packs to 0 |

The reflection texture stays allocated in every case, because `bloomComposite`
always binds it; only the dispatch and the strength are gated.

## WebGL2 fallback

No SSR and no full bloom chain (performance / complexity); the WebGL2 path is
untouched by ADR-0005 WS2. Instead:

- 3-point PBR in `MESH_FRAG` / `ROLLER_FRAG` (key + fill + rim + IBL)
- Studio / lab / drama sky via `u_skyMode`
- Mild vignette + Reinhard tonemap in fragment shader
- Stronger emissive multiplier so corona reads under simpler lighting

## Modifying looks

1. Edit presets in `src/seg-lighting-presets.ts`
2. If changing struct layouts, update WGSL in `bloom-shaders.js` and CPU packers together
3. Run `npm run check:post` (struct/packer contracts) and `npm run check:wgsl`
4. Changing the lighting rig changes the IBL bake. The compute path re-bakes
   every switch, so nothing to clear; on the CPU fallback clear the memo with
   `clearIblCache()` if you are editing presets live
5. Editing `envRadiance()` means editing it **twice** — `src/ibl-prefilter.ts`
   and `passes/ibl-prefilter-compute.wgsl` — or the look changes with the bake
   path. `npm run check:post` compares the shaping constants
6. Run `npm run build:site`
