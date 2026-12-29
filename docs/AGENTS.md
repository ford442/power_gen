# SEG WebGPU Visualizer — Agent & Contributor Guide

**Live demo:** https://ford442.github.io/power_gen/

This file is the **architecture map**. Specialized topics live in linked docs; do not treat old line-count comments or git history as source of truth.

---

## Find the entry point (< 5 minutes)

**New here?** (1) `npm install && npm run dev` → http://localhost:5173/ (2) open `src/main.ts` and follow `resolveRenderer()` (3) skim [`adr/`](./adr/) for durable decisions.

| What | Where |
|------|--------|
| **HTML shell / UI** | `src/index.html` (Vite root = `src/`) |
| **App bootstrap** | `src/main.ts` — renderer select, `window.*` APIs, operator wiring |
| **WebGPU scene** | `src/multi-device-visualizer.ts` → `MultiDeviceVisualizer` (GPU backend; plant is `LabSession`) |
| **WebGL2 fallback** | `src/renderers/webgl2/` → `WebGL2MultiDeviceVisualizer` |
| **Lab session** | `src/session/lab-session.ts` — operator, WASM plant, telemetry, energy, twin |
| **Renderer backends** | `main.ts` `await import()`s only the chosen one (`multi-device-visualizer` or `renderers/webgl2`); neither is in the entry chunk |
| **Renderer choice** | `src/renderers/renderer-selector.ts` |
| **Lab config** | `config/lab-config.json` → `generated/lab-config.ts`; the one URL / share-hash / storage reader is `src/config/lab-config.ts` — see [`LAB_CONFIG.md`](./LAB_CONFIG.md) |
| **Embed / classroom** | `src/embed/` — `?embed=1` postMessage endpoint, teacher console on `BroadcastChannel('seg-lab')` — see [`EMBED.md`](./EMBED.md) |
| **Device list** | `src/devices/device-registry.ts` + `src/devices/device-config.ts` (`DEVICE_CONFIG`) |
| **Shaders** | `src/shaders/` — see [`SHADERS.md`](./SHADERS.md) |
| **C++ / WASM physics** | `cpp/src/sim_core.*` + `src/wasm/seg-physics-bridge.ts` |
| **Telemetry** | `src/telemetry-hub.ts` + `src/telemetry/` — see [`TELEMETRY.md`](./TELEMETRY.md) |
| **Architecture decisions** | [`docs/adr/`](./adr/) (dual renderer, WASM, device catalog, …) |

```text
Browser loads src/index.html
        │
        ▼
   src/main.ts  ── resolveRenderer()
        │
        ▼
   LabSession  (plant, mode, telemetry, energy, twin, wasm)
        ├── MultiDeviceVisualizer (WebGPU pipelines / post / glTF)
        └── WebGL2MultiDeviceVisualizer (GLSL mesh/particles/lines)
                    │
                    ▼
        shared CPU physics (renderers/shared/)
        TelemetryHub.publishFrame each frame
```

**There is no** root-level `main.js` / `multi-device-visualizer.js` tree, and **no** `SEGVisualizer` class. Everything application-related is under `src/`.

### Local run

```bash
npm install
npm run dev          # → http://localhost:5173/  (HTTPS is off; localhost is a secure context)
npm run typecheck
npm run validate     # parallel: codegen → checks/typecheck/lint ∥ native C++ → node:test suites; per-step table
```

| Environment | URL |
|-------------|-----|
| Default (**WebGPU required**) | http://localhost:5173/ |
| Agent / no-GPU VM (explicit opt-in) | http://localhost:5173/?renderer=webgl2 |
| WASM plant | `?wasmPhysics=1` |
| Mock hardware twin | `?mockHardware=1` |
| Disable pulse-coil FDTD wave slice | `?fdtd=0` (ADR-0010) |

Default boot **hard-fails** if WebGPU probe fails (no automatic WebGL2).  
Cloud VMs with **no GPU adapter** must pass **`?renderer=webgl2`** intentionally.  
Probe breadcrumbs: `window.webgpuProbe`. Details: root [`AGENTS.md`](../AGENTS.md).

---

## What this product is

Client-side **multi-device physics lab**: real-time visualization of research apparatuses around the Searl Effect Generator (SEG), plus Heron, Kelvin, solar/LED, and experimental devices. **No backend**, no database — static site (GitHub Pages) + optional Web Serial hardware.

| Device id | Role | Fidelity notes (honest) |
|-----------|------|-------------------------|
| `seg` | Searl Effect Generator — rollers, flux, PBR meshes | Highest investment: layout presets, RK4 flux (WebGPU), operator plant |
| `heron` | Heron’s Fountain | Layout presets + Bernoulli/Darcy–Weisbach plant (TS = C++); good meshes. In focus on WebGPU the jet is an MLS-MPM liquid fed the plant's exit speed (`heronJetHeightM`); SI ballistic droplets on WebGL2 — [`FLUIDS.md`](./FLUIDS.md) |
| `kelvin` | Kelvin’s Thunderstorm | Capacitive plant with a spark gap. In focus the two streams are **charged drops**: Rayleigh–Plateau size and rate, the charge their induction ring gives them, the rings' and collectors' field on them — on the liquid solver on WebGPU, the same law on the CPU on WebGL2. The share that lands scales the plant's charging (`kelvinLandedShare`); out of focus it is 1. Break-up itself is not resolved — [`FLUIDS.md`](./FLUIDS.md#kelvins-dropper) |
| `solar` | LEDs + solar + battery | Photon paths + SOC; separate LED/solar TS/WGSL suite exists |
| `peltier` | Thermoelectric cooler | Current-driven module with a **resolved 1-D leg** (24 finite-volume cells + cold block, two plates, heat sink) on `ros23`; reproduces the textbook `ΔT_max = Z·T_c²/2`, `I_opt`, COP and `Q_h = Q_c + P_in` on native, WASM and TS. Load and current-direction setpoints; bodies coloured by their own temperature — [`FLUIDS.md`](./FLUIDS.md#peltier-cooler) |
| `mhd` | MHD channel | Mean-speed plant whose wall friction and Lorentz braking are derived from the Hartmann profile and the circuit, not tuned (WASM with `?wasmPhysics=1`, JS twin `physics/mhd-duct.ts`). In focus on WebGPU a **lattice-Boltzmann slice** of the duct's mid-plane (potential solve, four electrode pairs) is drawn as a panel: wall jets at the field's edges, current lines, what reaches the loads. The picture is the **analytic Hartmann profile**: parcels are timelines advected at `u(y)`, plus a profile card against the `B = 0` parabola, on both renderers. No numerical flow solve yet — [`FLUIDS.md`](./FLUIDS.md) |
| `maglev` | Quanta MagLev (plugin) | Spring–damper gap + Halbach B est.; WASM plant with `?wasmPhysics=1` — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md) |
| `homopolar` | Quanta Faraday disc (plugin) | L–R + back-EMF; WASM plant with `?wasmPhysics=1` — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md) |
| `halbach-viz` | Quanta Halbach viz (plugin) | CPU RK4 field lines + heatmap (JS); see gallery |
| `pulse-coil` | Quanta pulse coil (plugin) | Classroom series R–L + cap discharge + I/V oscilloscope sparkline; **JS plant only (by design)** — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md) |
| `transformer` | Quanta mutual induction (plugin) | Two-winding coupled-inductor RK4 ODE (`?wasmPhysics=1`, `SimMode=8`) + JS fallback mirroring it; flux billboards in focus — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md#transformer) |
| `vdg` | Quanta Van de Graaff (plugin) | Belt-charge / isolated-sphere / spark-gap ODE (`?wasmPhysics=1`, `SimMode=9`) + JS fallback; classroom electrostatics, not an HV engineering design — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md#vdg) |
| `hall` | Quanta Hall bench (plugin) | Algebraic `V_H = IB/(net)` (`?wasmPhysics=1`, `SimMode=10`) + JS fallback; **not** a calibrated metrology instrument — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md#hall) |
| `lorentz-sled` | Quanta Lorentz rail sled (plugin) | Lumped R–L + back-EMF + `F = I ℓ × B` vs friction (`?wasmPhysics=1`, `SimMode=11`) + JS fallback mirroring it; no FEM, no contact physics, no projectile — an educational rail motor, **not a railgun design tool** — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md#lorentz-sled) |
| `jumping-ring` | Quanta Thomson jumping ring (plugin) | Coupled L–M(h) RK4 ODE with ring mass/gravity (`?wasmPhysics=1`, `SimMode=12`) + JS fallback mirroring it; Lenz's law as motion. No eddy-current FEM, no projectile, and **no thermal state at all** — the ring never heats or melts — not an induction-furnace or launcher model — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md#jumping-ring) |
| `drop-tube` | Quanta Lenz drop tube (plugin) | Algebraic eddy drag on a point dipole in a thin-walled tube, `v_t = m·g/k`, stepped exactly; **JS plant only** (`wasmMode: null`) with a σ setpoint slider; Lenz's law as braking. No field solver, no skin depth, **no thermal state** — not a brake-design tool or launcher — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md#drop-tube) |
| `home-solar` | Home solar + battery (plugin) | Residential PV → inverter → LFP pack → house, grid as slack, over a 2-minute day: clear-sky sun × clarity (drive), NOCT panel temperature, flat inverter η, OCV(SoC) + R pack; **JS plant only** (`wasmMode: null`) with a House-load setpoint slider. `?homeMobility=1` lets the e-scooter charge from its AC bus (ADR-0023). Energy pipes + packet particles (mode 17). Not a sizing tool. |
| `e-scooter` | E-scooter energy system (plugin) | Hub motor (BLDC as a DC equivalent) with current-, voltage- and charge-limited regen, friction brake for the rest, NMC pack (OCV(SoC) + R) with lumped pack / winding / disc temperatures, deck solar, and pluggable extra generators (canopy, stem turbine, regen wheel, crank, range extender — `e-scooter-generators.ts`); **JS plant only** (`wasmMode: null`), real time (on the house's compressed clock while linked, `?homeMobility=1`); Rider / Sun / Extra generator setpoints, plus four commute ones while linked. Packet particles (mode 18). Not a design tool — [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md#e-scooter) |

Dashboard overview can enable **all** registered sim devices (typically 6 core + plugins). Particle budgets and mesh detail are **not** equal across devices — auto-quality and view LOD scale further. Do not document “full physical fidelity on every device.”

---

## Technology stack

| Layer | Tech |
|-------|------|
| App / UI | JavaScript ES modules, `src/index.html` |
| Typed physics / integration | TypeScript (`@webgpu/types`) |
| High-precision plant | C++20 → Emscripten WASM (`cpp/`, prebuilt under `src/wasm/sim-core/`; flat C ABI from `cpp/abi.json`, shared integrators in `cpp/src/core/`) |
| Primary GPU | WebGPU + **WGSL** |
| Fallback GPU | WebGL2 + **GLSL** (`renderers/webgl2/`) |
| Build | **Vite 5**, `root: 'src'`, `outDir: '../dist'`, `server.https: false` |
| Deploy | GitHub Actions Pages (`build:site`); optional Contabo via `deploy.py` |

**Not used:** Three.js, React, a custom game engine. Custom WebGPU/WebGL2 renderers keep control of bind groups, instancing, and offline WGSL validation.

---

## Language strategy

| Language | Own | Do not put |
|----------|-----|------------|
| **JavaScript** | WebGL2 path (`renderers/webgl2/**`), procedural geometry builders (`seg-geometry/**`, `seg-geometry-generators.js`), `shaders/generators/*` (`?raw` re-exports), `shaders/wgsl-include.js` | New authoritative physics formulas; new device plugin hooks (typed via `devices/types.ts`); dashboard layout (`DEVICE_CONFIG`) |
| **TypeScript** | `main.ts`, `session/`, `multi-device-visualizer.ts`, `multi-device-shaders.ts` (WGSL getter delegator), device registry/config, `device-instance.ts`, visualizer GPU collaborators, WASM bridge, shared url-params/view-lod/device-view, constants (`ValidatedConstants.ts`), telemetry, `pipeline-layout-cache.ts`, `devices/types.ts`, core/Quanta strategies, `scientific-ui/**`, `scientific-data.ts`, `seg-explainer/**`, `renderers/renderer-selector.ts`, `renderers/shared/primitive-geometry.ts`, `electromagnet-controller.ts`, `devices/register-plugins.ts`, SEG focus chrome (`seg-annotations`, `seg-diagram-2d`, `seg-materials`, `seg-enhanced-geometry`, `seg-roller-model`, `seg-stator-model`, `seg-frame-model`) | WebGL2 GLSL path; Three.js / gl-matrix (ADR-0003) |
| **C++** | `sim_core` plant (SEG rollers RK4, Heron/Kelvin/Solar/Peltier/MHD/Quanta state) | Browser DOM or GPU API calls |
| **WGSL** | WebGPU compute + render (`src/shaders/`) | WebGL2 fallback |
| **GLSL** | WebGL2 only (`renderers/webgl2/shaders.js`) | WebGPU path |
| **Python** | `deploy.py` only | App logic |

**Rules**

- New physics math and public numeric APIs → **TypeScript** (or C++ if part of the WASM plant).
- New draw/compute passes → **WGSL** in `passes/` + layout in `src/pipeline-layout/layouts/*.ts` + [`BINDINGS.md`](./BINDINGS.md); `check:wgsl` + `check:post` when CPU structs couple; document in [`SHADERS.md`](./SHADERS.md). No new `/* wgsl */` in JS.
- New device plugins implement the `DevicePlugin` interface from `src/devices/types.ts` — the single source of truth for plugin hooks and the `DeviceInstanceLike` / `VisualizerLike` shapes. Layout defaults go on `plugin.defaults` (core devices share `DEVICE_CONFIG` from `devices/device-config.ts`).
- `npm run typecheck` covers **`src/**/*.ts` + `generated/**/*.ts`** (`tsconfig.json`, `allowJs: true` / `checkJs: false`) **and** the JS that stays JS — `renderers/webgl2/**` + `seg-geometry/**` — via `tsconfig.js.json` (`checkJs: true`, `noImplicitAny: false`, rest of `strict` on). Type those files with JSDoc (`@param`, `@type`, `@typedef`, `import('…')` types), not `// @ts-nocheck`. JS modules that TS imports may carry a hand-written `.d.ts`.
- Runtime entry is **`src/main.ts`**. There is no `src/index.ts` barrel (deleted — nothing imported it).
- Physics constants SoT: `physics/constants.json` → codegen → `ValidatedConstants.ts` (ADR-0002/0006). Wolfram MCP manager was removed; do not reintroduce it on the default boot path.
- **Import style:** JS entry paths import TypeScript modules **extensionless** (e.g. `./telemetry-hub` → `telemetry-hub.ts`). TypeScript sources may use a `.js` emit suffix for cross-file references (`moduleResolution: bundler`). Do not use `from '…ts'` in app code.

### Hygiene (Wave 10 — complete)

| Item | Status |
|------|--------|
| 700-line rule restored: `cpp/src/sim_core_standalone.cpp` → `main` + CSV export, with one TU per `--mode` family under `cpp/src/standalone/` (`plant_smokes`, `system_smokes`, `golden`, `bench`; `GOLDEN_CASES` stays the SoT for `test:golden`) | Done |
| `webgpu-manager.ts` split into `webgpu-init/{adapter,canvas,device-lost}.ts`; public `WebGPUManager` statics unchanged | Done |
| `seg-dashboard-layout.css` split: shell / `seg-operator-chrome.css` / `seg-layout-presets.css` / `seg-overlays.css` (linked in that order from `index.html`) | Done |
| `workers/wasm-offline-worker.js` → `.ts` (typed `OfflineWorkerResponse`); Vite worker URL updated | Done |

### Catalog-driven telemetry chrome (Wave 8 — complete)

| Item | Status |
|------|--------|
| `physics/devices.json` carries a `telemetry` block (label / unit / digits / scale / format) per `telemetryKeys` entry; codegen emits `DEVICE_TELEMETRY_FIELDS` + `TELEMETRY_CSV_DEVICE_COLUMNS` and `check:catalog` hard-fails on a missing unit or a CSV column collision | Done |
| CSV/JSON export widened to v2: base SEG/lab-bus columns + one column per catalog device key; `cpp/src/telemetry_export.h` builds the same header from the generated list (`static_assert` on count drift) | Done |
| Replay feeds device columns back through `publishFrame({ devicePhysics })`, so `hall` / `vdg` / `lorentz-sled` round-trip, not only SEG RPM | Done |
| Operator focus chrome (footer + right-panel readout cells) generated from catalog fields with catalog units — the hand-rolled 14-branch per-device chain and mode-label map are gone | Done |
| One generic `CatalogGaugeStrip` in `scientific-ui/` replaces "a bespoke gauge class per device"; SEG gauges keep SEG focus | Done |

**Follow-up (done):** the mode-button row is catalog-generated (Wave 10), and the
per-device setpoint sliders (Lorentz B, Halbach segments, pulse-coil charge) are
now generated from a `setpoints` block in `physics/devices.json` — see
[Lab mode & setpoints](#lab-mode--setpoints). They still write the APIs they
always did; nothing steps a plant from an input handler.

### TypeScript migration (Wave 7 — complete)

| Item | Status |
|------|--------|
| `apply-wasm-plant.ts` derives `WASM_PLANT_MODES` + core/quanta wasm-ownership split from `generated/device-catalog.ts` (ADR-0008) instead of two hand-rolled id arrays | Done |
| `DeviceTelemetrySnap` + `telemetry-hub.ts` gain `vdg`/`hall`/`lorentz-sled` fields matching their catalog `telemetryKeys`; `Partial<>` casts removed from `seg-operator-panel.ts`; `check:catalog` now hard-fails on drift between the catalog and either file | Done |
| Live dashboard: `scientific-ui/**` (gauges + `manager.ts`), `scientific-data.ts` (deleted stub `scientific-data.d.ts`) → `.ts` | Done |
| `#lab=` tours/glossary: `seg-explainer/*` → `.ts` | Done |
| Boot policy + shared geometry: `renderers/renderer-selector.ts`, `renderers/shared/primitive-geometry.ts`, `electromagnet-controller.ts`, `devices/register-plugins.ts` → `.ts` | Done |
| SEG focus chrome: `seg-annotations`, `seg-diagram-2d`, `seg-materials`, `seg-enhanced-geometry`, `seg-roller-model`, `seg-frame-model` → `.ts`; deleted stub `seg-frame-model.d.ts` | Done |

**Still JavaScript (intentional):** `renderers/webgl2/**` (GLSL path, ADR-0001), `seg-geometry/**` + `seg-geometry-generators.js` (procedural builders), `shaders/generators/*` (thin `?raw` re-exports), `shaders/wgsl-include.js` / Vite plugin (`multi-device-shaders` is now `.ts`). The root `scientific-ui.js` / `scientific-ui-utils.js` shims and `wasm/offline-runner.js` (+ its hand-written `.d.ts`) are **deleted** — import `scientific-ui/index` / `scientific-ui/utils/index` and `wasm/offline-runner` directly. The last untyped worker, `workers/wasm-offline-worker`, is now `.ts` (Wave 10).

### TypeScript migration (Wave 6 — complete)

| Item | Status |
|------|--------|
| Session-adjacent: `camera-controller`, `multi-device-camera`, `sim-rate-controller`, `energy-pipe`, `performance-profiler`, `post-processing-config`, `seg-lighting-presets`, `seg-layout`, `heron-layout`, `ibl-prefilter` → `.ts` | Done |
| GPU upload / device plumbing: `device-geometry`, `device-uniforms`, `device-compute`, `device-pipeline-manager`, `device-mesh-layouts`, `devices/device-setup`, `devices/overview-cull`, `devices/particle-budgets`, `devices/layout-packer`, `devices/material-roles` → `.ts` | Done |
| Twin / UI chrome: `hardware-bridge`, `hardware-panel`, `hardware-twin-badge`, `debug-panel`, `seg-operator-panel` → `.ts` | Done |
| glTF: `assets/gltf/*` → `.ts`; deleted stub `.d.ts` for `gltf-gpu`, `prop-registry`, `overview-cull`, `layout-packer`, `device-mesh-layouts` | Done |
| Retire Wolfram status panel UI (ADR-0006 follow-up) | Done |

**Still JavaScript:** the intentional set listed under Wave 7 below. The Wave-6 leftovers (`scientific-ui/gauges/**`, `seg-annotations`, `electromagnet-controller`, `devices/register-plugins`, `scientific-data`) were all migrated in Wave 7; the Wolfram status gauge was removed, not migrated.

### TypeScript migration (Wave 5 — complete)

| Item | Status |
|------|--------|
| Extract `DEVICE_CONFIG` → `devices/device-config.ts`; invert debug-panel import | Done |
| `device-registry.js` → `.ts`; core plugins register layout via `defaults` | Done |
| `device-instance.js` → `.ts` | Done |
| Visualizer mixins → `.ts` (`scene-setup`, `render-loop`, `setup-geometry`, …) | Done |
| `wasm/seg-physics-bridge.js` → `.ts`; delete stub `.d.ts` | Done |
| `assets/scene/scene-node.js` + shared `url-params` / `view-lod` / `device-view` → `.ts` | Done |
| Delete `WolframMCPManager` from default boot; ADR-0006 updated | Done |

**Still JavaScript (as of Wave 5):** WebGL2 path, procedural geometry builders, scientific-ui gauges, debug-panel UI, some device managers — all but the intentional set were migrated in Waves 6–7 (see above).

### TypeScript migration (Wave 4 — complete)

| Item | Status |
|------|--------|
| `multi-device-visualizer.js`, `main.js` → TS | Done |
| `devices/core/*.js`, `devices/quanta/*.js` strategies → TS | Done |

### TypeScript migration (Wave 3 — complete)

| Item | Status |
|------|--------|
| `devices/types.ts` — canonical `DevicePlugin` + instance/visualizer contracts | Done |
| `pipeline-layout-cache.js` → `.ts` with string-literal layout names | Done |
| `devices/update-helpers.js` → `.ts` | Done |
| `devices/device-update.js` / `device-render.js` → `.ts` | Done |
| `renderers/shared/bind-group-cache.js` → `.ts` | Done |

### TypeScript migration (Wave 2 — complete)

| Item | Status |
|------|--------|
| Normalize imports (no `from '…ts'` in app paths) | Done |
| `telemetry/` modules → `.ts` | Done |
| `telemetry-hub.ts`, `webgpu-manager.ts`, `seg-operator-state.ts` | Done |
| Shared plant (`renderers/shared/*.ts`) | Done (Wave 1) |

---

## Architecture (Vite `root = src/`)

```
power_gen/
├── src/                          # ← Vite root (not repo root)
│   ├── index.html                # Dashboard chrome + canvas
│   ├── main.ts                   # Bootstrap only
│   ├── session/                  # LabSession host (plant, mode, telemetry)
│   ├── multi-device-visualizer.ts
│   ├── visualizer/               # WebGPU GPU collaborators (geometry, post, glTF, frame loop)
│   ├── webgpu-manager.ts         # Device lifetime (init / reinit); statics delegate to webgpu-init/
│   ├── webgpu-init/              # adapter.ts (negotiation) · canvas.ts (configure) · device-lost.ts
│   ├── pipeline-layout-cache.ts  # Explicit layouts + BindGroupLayoutName
│   ├── device-instance.ts / devices/  # Registry, config, plugins, mixins
│   ├── energy-pipe.ts            # Overview energy transfer viz (+ network)
│   ├── telemetry-hub.ts
│   ├── telemetry/                # Export, replay, sampler, schema (all .ts)
│   ├── seg-operator-state.ts
│   ├── renderers/
│   │   ├── renderer-selector.ts
│   │   ├── shared/               # CPU physics both backends (mostly .ts)
│   │   └── webgl2/               # GLSL fallback (stays JS)
│   ├── shaders/                  # WGSL common/ + passes/ + generators/
│   ├── wasm/                     # Typed bridge + sim.ts → sim_core
│   │   └── sim-core/             # Committed sim_core.wasm (no glue) + generated abi.generated.ts + instantiate.ts
│   └── *.ts                      # Typed physics
├── cpp/                          # Native + Emscripten sources
├── firmware/seg-driver/          # Experimental MCU sketch (see below)
├── docs/                         # This guide + ADRs + domain docs
├── vite.config.js
└── package.json
```

| Path | Entry class | Backend |
|------|-------------|---------|
| Primary | `MultiDeviceVisualizer` | WebGPU |
| Fallback | `WebGL2MultiDeviceVisualizer` | WebGL2 |
| Host | `LabSession` | Shared plant / mode / telemetry |

**Frame loop (both backends):** `LabSession.stepPlant` → backend device visuals → `LabSession.publishFrame` → encode draw.

**One plant clock.** `stepPlant` returns (and keeps as `session.plantBatch`) the
frame's `simSteps` and operator `drive`. Every JS device plant steps over that
batch — WebGL2 through `stepJsDevicePlant`, WebGPU's `device-update.ts`
through `visualizer.plantBatch` — never over the frame's `deltaTime`, so the
JS plants, the operator and the C++ plant follow the same pause, `[` `]`,
speed slider and live-experiment batch cut. Particles and other visuals stay
on frame time. `npm run test:experiments:live` drives a headless `LabSession`
in this order and holds the live runs to the offline ones.

### Plant worker (off-frame plant step)

`LabSession.stepPlant` no longer integrates on the animation-frame call stack
when a `Worker` is available. What moves is exactly what `stepPlant` used to
step: the SEG operator (JS) and, with `?wasmPhysics=1`, the C++ focus plant —
`src/workers/plant-worker.ts` runs the same `segOperator.step` /
`applyWasmPlant` code against its own mirror and its own `sim_core.wasm`
instance. Field coupling, per-device visuals (`device.update` /
`stepDevicePhysics` for non-focus benches), particles, energy network and
`publishFrame` stay on the main thread with the GPU (ADR-0007: the worker
never calls `requestAdapter`).

| Piece | File |
|-------|------|
| Host (queue, epoch, apply) | `src/session/plant-worker-host.ts` |
| Message protocol + packed snapshot | `src/session/plant-worker-protocol.ts` |
| Worker entry | `src/workers/plant-worker.ts` |
| Contract test (Node `worker_threads`) | `scripts/tests/plant-worker.test.mjs` → `npm run test:plant-worker` |
| Plant snapshot calls (`plantSave` / `plantLoad`, lazy) | `src/session/plant-worker-snapshot.ts` — [`SNAPSHOTS.md`](./SNAPSHOTS.md) |

- **One frame of latency (by design).** Frame N applies batch N−1's result,
  then posts frame N's substeps. The plant the renderer draws is one frame
  behind the substeps the session clock issued; `getRendererInfo().plant.latencyFrames`
  reports `1` on this path, `0` in-loop.
- **One batch in flight.** Substeps issued while a batch runs queue up and ride
  the next one (capped at 24 — 4 frames of `SimRateController.MAX_SUBSTEPS`),
  so a slow worker does not lose sim time.
- **Session clock stays authoritative.** The worker only steps what it is sent:
  pause (`dt = 0`) posts nothing, `.` posts one step, `[` `]` scale dt before
  it is sent. The worker never free-runs.
- **Button presses win.** START / STOP / E-stop / reset / replay bump
  `segOperator.epoch`; a result computed under an older epoch is dropped and its
  substeps re-run from the new state. Knobs (drive, field, load) are read at
  post time and simply take effect one frame later. In hardware
  **closed-loop** twin mode the override is the twin's *filtered* ω (the EKF,
  ADR-0019) and is written before the post (`PlantWorkerFrame.beforePost`) as
  well as after the step, so the worker integrates from the estimate — the old
  "integrates from its own ω" gap is closed (#257).
  A restored plant snapshot wins at its epoch boundary and holds the override
  until the next sensor sample ([`SNAPSHOTS.md`](./SNAPSHOTS.md#hardware-twin-which-ω-wins),
  `npm run test:twin-snapshot`).
- **No SharedArrayBuffer.** Requests are structured-cloned; the plant result is
  a transferred `Float32Array` (layout in `plant-worker-protocol.ts`, strides in
  [`PHYSICS_CONSTANTS.md`](./PHYSICS_CONSTANTS.md#particle-layouts)). Default
  Pages / `file:` boot needs no COOP/COEP headers.
- **`segWasm` stays truthful.** The main-thread `sim_core` instance is not
  stepped on this path, so the host publishes the worker's mode plant into the
  bridge (`segWasm.getMode()` / `getModePlant()` / `lastRollerMeanOmega`).
  Both instances load (≈ 60 KB wasm + 16 MB initial heap each) — the main one
  still serves the debug-panel benchmark and the in-loop fallback. Their C++
  plant states are independent, so a hand-over between paths (the worker
  becoming ready a few frames after boot, or enabling WASM from the debug
  panel) restarts the focus plant once from the worker's instance.
- **Emscripten:** the release `ENVIRONMENT=web` glue already runs in a
  dedicated worker (it only needs `fetch` + `WebAssembly`), so no
  `ENVIRONMENT=worker` target was added. `src/wasm/index.ts` loads it with
  `importScripts` (production: Vite emits the worker as a classic IIFE) or by
  evaluating the fetched glue (dev: module worker).

**Fallback — in-loop step, exactly as before** (`plant.backend === 'in-loop'`,
`plant.fallbackReason` says why): no `Worker` global · `?plantWorker=0` ·
worker not ready yet (first frames after boot) · worker threw (it is terminated
and never retried) · `?wasmPhysics=1` but the worker could not load `sim_core` ·
replay (plant step bypassed anyway).

**Measuring it:** F3 → *Plant step (CPU)* shows main-thread ms inside
`stepPlant` and the worker's batch ms; `window.getRendererInfo().plant` has the
same numbers plus queue depth and dropped results. Compare against
`?plantWorker=0`. Golden JS ⇄ C++ parity (`npm run test:golden`) stays
in-process and does not involve the worker.

**WebGPU context (high level):** one adapter/device in `WebGPUManager` (`featureLevel: core` only — compat-only browsers hard-fail with an explicit message); depth `depth24plus` or `depth32float` when SSR is on; canvas preferred format, `alphaMode: 'opaque'`, explicit `colorSpace` + `toneMapping`. Full matrix: [`WEBGPU.md`](./WEBGPU.md). WebGL2 gaps: [`WEBGL2.md`](./WEBGL2.md).

Architecture decisions: [`docs/adr/`](./adr/).

---

## Query-parameter matrix

<!-- lab-config:begin — AUTO-GENERATED from config/lab-config.json; edit that file, then npm run codegen:lab-config -->

**Precedence (every field):** URL query param > share-link hash (`#lab2=`, or a
legacy `#lab=v1;…`) > `localStorage` > default. Booleans accept
`1/0/on/off/true/false/yes/no` everywhere; numbers are finite-checked and
clamped, so NaN from a hand-edited link never reaches a plant; anything
unparsable falls through to the next layer. One reader —
`src/config/lab-config.ts`. `npm run check:lab-config` fails on drift and
`npm run lint` on raw `location.search` / `localStorage` access anywhere else
in `src/`.

| Param | Values | Default | Stored | Share | Effect |
|-------|--------|---------|--------|-------|--------|
| `renderer` | `webgpu` \| `webgl2` | **webgpu** (required) | `seg-renderer` | — | Force backend. `webgl2` is **opt-in only** (not auto-fallback). A stored `seg-renderer=webgl2` is ignored for default boot (only a stored `webgpu` is honoured); `window.DEBUG_RENDERER` still sits between URL and storage. |
| `wasmPhysics` / `wasm` | `1` \| `0` | off | `useWasmPhysics` | yes | Enable the C++ WASM plant (`seg-physics-bridge`). `wasm` is an alias. The debug-panel toggle persists it. |
| `plantWorker` | `1` \| `0` | on (when `Worker` exists) | — | — | `0` keeps `LabSession.stepPlant` on the animation frame instead of the plant worker — A/B timing, or debugging the worker. See **Plant worker** above. |
| `seed` | `0`–`4294967295` | unseeded (`Math.random`) | `seg-sim-seed` | yes | Deterministic RNG seed (Mulberry32) for particle init, telemetry and replay. Share links and experiments carry it. |
| `gpuPower` | `low` \| `low-power` | `high-performance` | `seg-gfx-gpu-power` | — | Adapter / WebGL2 context `powerPreference: 'low-power'` (tablet / projector carts). Unset or any other value keeps the default boot. |
| `gpuTiming` | `1` \| `0` | off | — | — | Request the `timestamp-query` feature; enable queries in the debug panel after reload. While they are on, auto-quality judges load by GPU time. |
| `p3` | `1` \| `0` | off | `seg-gfx-p3` | — | WebGPU canvas `colorSpace: 'display-p3'` (default `srgb` for CI screenshots). |
| `hdr` | `1` \| `0` | off | `seg-gfx-hdr` | — | `rgba16float` canvas with `toneMapping.mode: 'extended'` **only if** the display reports `(dynamic-range: high)`; bloom composite then outputs linear HDR (`outputLinearHdr`, extended sRGB encode in-shader) instead of ACES. Ignored with `color=legacy`. |
| `color` | `linear` \| `legacy` | **linear** | — | — | WebGPU colour pipeline (#223): float scene / TAA / bloom mip chain, composite through the canvas `-srgb` view, authored colours decoded to linear, retuned look presets. `legacy` keeps the old 8-bit, no-encode path for one release. `getRendererInfo().colorPipeline` reports the formats — [`LIGHTING_RIG.md`](./LIGHTING_RIG.md#colour-pipeline-color-223). |
| `quality` | `auto` \| `low` \| `high` \| `ultra` | `auto` | `seg-gfx-quality` | — | WebGPU quality. `auto` lowers the resolution (to 0.6), then the effects tier, only when the GPU is the limit — a capped 30 Hz display stays at `high` ([`PERFORMANCE.md`](./PERFORMANCE.md#auto-quality)). The others are fixed: `ultra` is `high` with a 4096² shadow map and 1.5× particle caps, and `auto` never picks it. Also in the Graphics settings panel. |
| `renderScale` | `0.5`–`1` | `1` | `seg-gfx-render-scale` | — | WebGPU backbuffer scale vs exact device pixels (`devicePixelContentBoxSize`); the canvas is also clamped to `maxTextureDimension2D` — [`WEBGPU.md`](./WEBGPU.md). Clamped; `≤ 0` or unparsable is `1`. Any given value also turns auto-quality's dynamic resolution off. |
| `capture` | `1` \| `0` | off | — | — | WebGL2 `preserveDrawingBuffer: true` (also on when `navigator.webdriver`). |
| `ssr` | `1` \| `0` | on | — | — | Screen-space reflections kill switch (the quality tier still gates SSR to high/ultra). `window.SEG_SSR_ENABLED` applies when the URL does not say. |
| `taa` | `1` \| `0` | on | `seg-gfx-taa` | — | Temporal AA kill switch (WebGPU only; the tier still gates TAA to high/ultra focus). `window.SEG_TAA_ENABLED` applies when the URL does not say. |
| `fxaa` | `1` \| `0` | on | `seg-gfx-fxaa` | — | FXAA kill switch (WebGPU only). FXAA smooths every frame TAA does not resolve: overview, `medium` / `low` focus, `?taa=0`; off at the `critical` tier — [`LIGHTING_RIG.md`](./LIGHTING_RIG.md#anti-aliasing). |
| `gpuChores` | `0` \| `js` \| `wasm` \| `webgpu` | `auto` | `seg-gpu-chores` | — | Meter backend kill / force. `0` / `off` / `js` = JS goldens (stored `seg-gpu-chores=off` too). Never opens a second GPU API. |
| `layout` | `searl` \| `roschin` \| `legacy` | preset default (`roschin` under `prototype=lab`, else `searl`) | — | yes | SEG layout pack. The layout control rewrites this param. |
| `segPolarity` | `alternating` \| `same` | `alternating` | — | yes | Which way up the SEG's ring magnets are: each ring opposite to the next, or all alike; the rollers of a ring always oppose their own ring. It changes the magnetic hold in both plants (ADR-0024). The Magnetic hold panel rewrites this param. |
| `segForces` | `1` \| `0` | off | — | yes | Force arrows on one SEG roller per ring: magnetic pull, centrifugal load and their difference. Model output, SEG in focus only (ADR-0024). The Magnetic hold panel rewrites this param. |
| `heronLayout` | `classic` \| `compact` \| `tower` \| `wide` \| `spiral` | `classic` | `heron-layout` | yes | Heron vessel layout. The layout control rewrites this param and the stored preset. |
| `prototype` | `lab` \| `showroom` \| `searl` \| `roschin` \| `godin` | `showroom` | — | yes | SEG roller prototype look / lab effects. `window.SEG_PROTOTYPE_PRESET` applies when the URL does not say. |
| `frame` | `full` \| `minimal` \| `off` | `full` | — | yes | SEG structural frame complexity. |
| `gltfHousing` | `1` \| `0` | on (WebGPU) | — | — | Default for **all** glTF CAD props (per-device, focus-only). A per-prop switch overrides it, so `?gltfHousing=0&gltfStand=1` shows one prop alone — [`GLTF_ASSETS.md`](./GLTF_ASSETS.md). |
| `gltfCoilFormer` | `1` \| `0` | follows housing | — | — | Coil former GLB; `0` skips that prop. |
| `gltfStand` | `1` \| `0` | follows housing | — | — | Stand GLB; `0` skips that prop. |
| `gltfBasePlate` | `1` \| `0` | follows housing | — | — | Base plate GLB; `0` skips that prop. |
| `gltfTransformerCore` | `1` \| `0` | follows housing | — | — | Transformer C-core GLB (transformer focus); `0` skips that prop. |
| `gltfVdgTerminal` | `1` \| `0` | follows housing | — | — | Van de Graaff terminal GLB (vdg focus); `0` skips that prop. |
| `gltfHeronVessels` | `1` \| `0` | follows housing, **classic preset only** | — | — | Heron glass vessels GLB (heron focus). Baked for `heronLayout=classic`; the other four presets re-route the plumbing, so the prop stays off there whatever this says — [`GLTF_ASSETS.md`](./GLTF_ASSETS.md). |
| `gltfKelvinJars` | `1` \| `0` | follows housing | — | — | Kelvin header tank + insulated collection jars GLB (kelvin focus); `0` skips that prop. |
| `gltfThomsonStand` | `1` \| `0` | follows housing | — | — | Thomson ring stand GLB — core, bobbin, rest shoulder, travel stop (jumping-ring focus). The ring itself stays procedural. |
| `look` / `lighting` | `studio` \| `lab` \| `drama` | `studio` | — | yes | Lighting + post look. `lighting` is an alias; `window.SEG_LIGHTING_LOOK` applies when nothing else says. |
| `labMode` | `showroom` \| `lab` \| `twin` | none | `seg-lab-mode` | yes | Apply a **preset bundle** (look, explainer/coupling chrome, twin panel, residual gauges, post floor). An explicit flag (URL or share link) still wins at boot — see [Lab mode & setpoints](#lab-mode--setpoints). The header control remembers the last choice. |
| `class` | `1` \| `0` | off | — | yes | Classroom mode (large labels, reduced chrome), same switch as the explainer checkbox and `#lab=…;class=1`. Also keeps the explainer on screen under `labMode=showroom`. |
| `mockHardware` | `1` \| `0` | off | — | — | Hardware twin mock transport (no serial port). Other links (`serial` / `bluetooth` / `usb`) are chosen from the Hardware Twin panel — each needs a user gesture for its chooser. |
| `mockParamError` | `0`–`0.5` | `0` | — | — | Mock rig parameter error (#257): with `?mockHardware=1` the mock board is a ground-truth rig whose catalog θ (inertia, friction, coil R/L, k_e) are off by ± this fraction, plus the catalog process and sensor noise — so the twin's estimator shows a model mismatch and **Calibrate** has a right answer to recover — [`adr/0019-calibrated-twin.md`](./adr/0019-calibrated-twin.md). |
| `energyCoupling` | `1` \| `0` | off (visual-only pipes) | `seg-energy-coupling` | yes | Clamp overview pipe flow by simulated lab power budget (`EnergyNetwork`). The pipe graph itself is `physics/coupling.json` → `generated/lab-coupling.{ts,h}` (ADR-0013 rider). |
| `fieldCoupling` | `1` \| `0` | off (local bench B) | `seg-field-coupling` | yes | Feed a source device's simulated **B** estimate into a destination plant (`FieldNetwork`: `halbach-viz`→`hall`, `homopolar`→`hall` while Halbach is off, `mhd`→`lorentz-sled`), clamped to the destination's catalog range — ADR-0011. One live source per destination. Deliberately a **separate** switch from `energyCoupling`: one toggle cannot honestly claim both watts and tesla are live. |
| `chargeCoupling` | `1` \| `0` | off (isolated bench voltages) | `seg-charge-coupling` | yes | Seed the Kelvin inductor with the Van de Graaff sphere's potential at the bench, `V·r/d`, clamped to Kelvin's breakdown (`ChargeNetwork`: `vdg`→`kelvin`) — ADR-0013. A **third** separate switch: never implied by, and never implies, `fieldCoupling` or `energyCoupling`. Not a Laplace solve, not calibrated kilovolts. |
| `homeMobility` | `1` \| `0` | off (isolated benches) | `seg-home-mobility` | yes | Link `home-solar` and `e-scooter` on one simulated clock: the scooter charges from the house's AC bus and rides a daily 20 km commute, with a live Sankey, a kWh ledger and the no-grid challenge (`MobilityNetwork`) — ADR-0023. A **fourth** separate switch, and the only one that transfers energy between plants; it reads none of the illustrative benches. Simulated, not metrology. |
| `replay` | `1` \| `0` | off | — | — | Show the telemetry replay scrubber (load `.seg-replay.json` / CSV; plant step bypassed until you take over from a snapshot keyframe). |
| `fdtd` | `1` \| `0` | on | — | — | `0` kills the 2D wave slice (WebGPU panel **and** the WebGL2 micro-grid readout) — ADR-0010. |
| `fdtdMaterials` | `1` \| `0` | on | — | — | μ_r armature + copper turns in the wave slice. `0` reverts to the ADR-0010 vacuum kernel, for a side-by-side comparison — ADR-0012. |
| `fdtdDrive` | `coil` \| `transformer` | `coil` | — | — | What modulates the slice's source amplitude: the pulse coil's discharge current, or the transformer bench's core flux (continuous AC). Winding *geometry* is unchanged; falls back to `coil` if that bench isn't in the lab — ADR-0012. |
| `fluid` | `auto` \| `off` \| `low` \| `high` | `auto` | — | — | The GPU liquid solver (MLS-MPM, ADR-0022), on the benches that own a liquid — Heron's jet so far. WebGPU and focus view only. `auto`: a 64³-class grid and 40k particles at the `high` quality tier, 32³ / 15k at `medium` and `low`, off at `critical`. `high` forces the 96³ / 120k tier, which `auto` never picks (its frame cost is unmeasured). `off` (or `0`) leaves the stand-in droplets on a fixed path, which the bench's note says are not a liquid. Left at `auto`, Showroom asks for the largest tier the profiler allows and Twin for none, and a tier the profiler could not hold is not built again on that page. Shown at one sixth of real speed — [`FLUIDS.md`](./FLUIDS.md). |
| `thermal` | `1` \| `0` | off | — | — | `1` draws every bench in the **IR view**: false colour by temperature on a fixed −40 … +80 °C scale, on both renderers. Peltier shows its plant's node temperatures; the pulse coil and the drop tube carry a lumped body heated by what their plants dissipate; every other bench is at room temperature, because it has no thermal model. Particles are dimmed. Simulated, not thermography — docs/FLUIDS.md → IR view. |
| `fieldVolume` | `1` \| `0` | on | — | — | `0` kills the 3-D magnetostatic field volume and everything that reads it (volume field lines, slice, isosurfaces, charged particles, probe GPU readback; WebGL2's CPU slice readout) — ADR-0017. Focus view, `medium` tier and up (64³; 128³ at `high`), on benches with a catalog `fieldSources` row. |
| `fieldSlice` | `off` \| `x` \| `y` \| `z` | `off` | — | yes | Field slice plane through the focused bench's volume, normal to the given axis (|B| colour map; the field panel drags the offset; a click on the plane sets the probe) — ADR-0017. |
| `fieldSliceMode` | `heat` \| `arrows` \| `lic` | `arrows` | — | yes | Slice overlay: `heat` (|B| only), `arrows` (in-plane direction glyphs), `lic` (line-integral convolution). WebGPU only. |
| `fieldIso` | `1` \| `0` | off | — | yes | |B| = k isosurfaces ray-marched through the volume — computed shells of the modelled sources; on SEG they replace the hand-modelled Roschin–Godin walls, labelled as a model. WebGPU only — ADR-0017. |
| `fieldParticles` | `off` \| `electron` \| `proton` \| `alpha` | `off` | — | yes | Charged particles pushed through the volume (Boris, non-relativistic, time slowed so a gyration is visible; E from the bench's catalog `efield`). WebGPU, not on `low` tier — ADR-0017. |
| `halbachLinear` | `1` \| `0` | off | — | yes | Lay the Halbach bench out as a linear array instead of a ring (read when the bench is created; share links switch it live). |
| `audio` | `1` \| `0` | off | — | — | Lab sonification (spark clicks, coil buzz, SEG drone, MHD flow bed). Arms the graph; an `AudioContext` still waits for a user gesture, and the header badge mutes it — [`LAB_AUDIO.md`](./LAB_AUDIO.md). |
| `offline` / `sw` | `1` \| `0` | on (production http(s) boots) | — | — | Offline PWA service worker: precaches the hashed build, WASM and GLBs so a classroom boots without a network, and asks before applying an update. `0` skips registration **and** unregisters a worker from an earlier visit (the kill switch for a bad deploy). Dev, `file:` and plain-http LAN hosts never register — [`CLASSROOM.md`](./CLASSROOM.md). |
| `recordControl` | `1` \| `0` | on | — | — | The Record row (10 / 30 / 60 s clips, burned-in timestamp and disclaimer) in the Telemetry Export panel. `0` hides it; `window.recordBench(seconds)` stays available — [`CLASSROOM.md`](./CLASSROOM.md). |
| `embed` | `1` \| `0` | off | — | — | Embed mode: hide the dashboard chrome and accept the typed `postMessage` protocol from `embedOrigins` — [`EMBED.md`](./EMBED.md). |
| `embedOrigins` | comma-separated origins | this page's own origin only | — | — | Origins allowed to drive an `?embed=1` lab over `postMessage` (exact `scheme://host[:port]` matches; `*` is refused). The parent page's messages from anywhere else are ignored. |
| `teacher` | `1` \| `0` | off | — | — | Open the teacher console: broadcast a config / experiment to every student tab of this lab on the same origin (`BroadcastChannel('seg-lab')`) and see a roster — [`EMBED.md`](./EMBED.md). |
| `experiment` | experiment id | none | — | yes | Open the experiment panel on this reference experiment (`src/experiments/*.experiment.json`) — [`EXPERIMENTS.md`](./EXPERIMENTS.md). |
| `challenge` | challenge id | none | — | yes | Open the challenge panel on this challenge (`src/challenges/*.challenge.json`) — [`CHALLENGES.md`](./CHALLENGES.md). |
| `mode` | device id \| `overview` | overview | — | yes | Focused bench at boot (any catalog device id, or `overview`). An unknown id shows the overview and a message. |
| `circuit` | example id \| netlist `{ v: 1, e, w, … }` | none | — | yes | Circuit Lab netlist (#256): a bench port wired to drawn R, C, L, diodes, switches and meters, solved by the C++ MNA solver (needs sim_core.wasm). `?circuit=<id>` opens an example (`src/circuit/examples.ts`); share links and `.lab.json` carry the whole netlist — [`CIRCUIT.md`](./CIRCUIT.md). |
| `twinProfile` | `tp1;…` calibration profile | catalog nominal | — | yes | Hardware twin calibration profile (#257): the fitted rig parameters as deltas on the catalog nominal, their covariance and the fit R², from the Hardware Twin panel's **Calibrate**. The estimator uses it on any machine; a profile for another catalog rig is refused. Simulated, not metrology — [`adr/0019-calibrated-twin.md`](./adr/0019-calibrated-twin.md). |

**Share-link state** — not query params; carried by `#lab2=` links and
`.lab.json` (`window.lab.loadConfig`), applied live:

| Field | Values | Default | Effect |
|-------|--------|---------|--------|
| `challengesDone` | `id` or `id=best`, comma-separated | none | Challenges this browser has solved, with the best score where one is kept — [`CHALLENGES.md`](./CHALLENGES.md). |
| `drive` | `0`–`1` | unset | Operator drive (0–1). |
| `field` | `0`–`1` | unset | SEG base field strength (0–1). |
| `bmult` | `0.5`–`2` | unset | Explainer field multiplier B×. |
| `highlight` | string | unset | Explainer annotation highlight id. |
| `tour` | `1` \| `0` | unset | Play the focused bench's guided tour. |
| `tourStep` | `0`–`999` | unset | Tour step to open on. |
| `setpoints` | `{ <setpoint id>: value }` | none (plants free-run) | Pinned catalog setpoints (`physics/devices.json` `setpoints[]`), clamped to each setpoint's range. |
| `homeMobilityState` | `hm1;…` the linked day | a fresh day | Where the linked home ↔ scooter day was when the link was copied: hour, both states of charge, the leg, the ledger and the challenge. Only with `homeMobility`; the commute sliders travel in `setpoints` — [`adr/0023-home-mobility-transfer.md`](./adr/0023-home-mobility-transfer.md). |

**Share links v2:** `#lab2=` + base64url(`deflate-raw`(JSON of the non-default
share fields)), native `CompressionStream` (an uncompressed `j` codec where
it is missing), no library. Only share fields travel — a link cannot pick the
renderer or GPU flags. Old `#lab=v1;…` links still parse. A query param
still outranks the hash, so loading a `.lab.json` also drops the params it
overrides from the address bar. Details: [`LAB_CONFIG.md`](./LAB_CONFIG.md).

<!-- lab-config:end -->

Example:

```text
http://localhost:5173/?renderer=webgl2&wasmPhysics=1&layout=searl&look=lab&frame=minimal
```

### Lab mode & setpoints

`?labMode=showroom|lab|twin` (or the three header buttons) applies one bundle —
`src/lab-mode.ts`, a table plus a `planLabMode()` that subtracts whatever you set
by hand. **Precedence:** at boot an explicit flag wins over the bundle; clicking a
header button is an explicit choice and applies the whole bundle (and is
remembered). No router, no framework — it calls the same setters the flags and
panels already use.

| | `showroom` | `lab` | `twin` |
|---|---|---|---|
| Lighting look | `studio` (`?look=drama` wins) | `lab` | unchanged |
| Explainer / tours / classroom | hidden, classroom off (`?class=1` keeps them) | visible | visible |
| Coupling switches (field / charge) + their "off" disclaimers | hidden; all three buses forced off *for the session* (stored preferences untouched; an explicit `?fieldCoupling=1` etc. stays on and keeps its switch visible) | visible, still default-off | visible |
| Lab audio | muted if running (never *starts* audio — still `?audio=1` + a gesture) | allowed | allowed |
| Hardware Twin panel | folded to its title | open | open |
| Shadow-residual gauges (scientific panel) | — | — | opened (closed again on leave, unless you opened it) |
| Post stack | held at the `high` gates (`profiler.postTierFloor`; particles/FDTD still follow the live tier) | auto | auto |
| Liquid solver (`fluid` left at `auto`) | the largest tier the profiler allows — 96³ only while it holds `high` (`?fluid=` wins) | `auto` | none (`?fluid=low` wins) |
| Leaving the mode with a live link | — | — | `bridge.coast()` (never disconnects) |
| CAD props | default (on; `?gltfHousing=0` and per-prop flags still win) | same | same |

Twin does **not** force `?mockHardware=1`: serial / BLE / USB still need their own
gesture. Kiosk: `?labMode=showroom&look=drama&audio=1` (audio gesture-gated).
Classroom: `?labMode=lab&class=1`. Bench: `?labMode=twin`. With no mode anywhere
nothing is applied and no button is pressed — the dashboard is exactly the
flag-driven one it was.

**Setpoint sliders** are catalog rows, not markup. `physics/devices.json`
`setpoints[]` → `DEVICE_SETPOINTS` (`npm run codegen:catalog`) →
`src/setpoint-sliders.ts` builds one "Bench setpoints" panel per bench into
`#device-setpoints` and shows the focused bench's. Fields: `id` (camelCase; also
the DOM stem `<id>Slider` / `<id>Value` / `<id>Source`), `label`, `min`, `max`,
`step`, `unit`, `digits`, `stateKey`; optional `api` (an existing `window`
function that owns the write, e.g. `setLorentzFieldT`), `liveKey` (what the
slider shows while unpinned), `releasable` (adds an **Auto** button that hands the
quantity back to the plant), `auto` (the value the plant uses while unpinned),
`link` (a LabConfig flag: the slider shows only while that link is on) and `note`. A slider only *writes* — `api(value)` or
`physicsState[stateKey] = value` — and the plant clock reads it next step.
START/STOP/drive are session-level and are not generated. The shipped three:
Lorentz B (`setLorentzFieldT`, local setpoint), Halbach **N** (pins N; the drive
still sets the magnetisation angle) and pulse-coil **charge target** (replaces
drive × V_max; the drive slider still arms the auto-fire). `#lab=` `hseg` /
`pcap` / `lfield` go through the same path (`pcap=0` means "unset": links captured
before `pcap` was a pinned target carry the instantaneous cap voltage).

**Focus announcements:** `src/focus-live-region.ts` keeps a visually hidden
`role="status"` region that says the lab mode and one headline number (the
bench's first catalog telemetry field) once per focus change, ~0.5 s after the
switch; `#device-readout` is named `"<bench> readout"`.

---

## Responsive shell and user messages

- **Layouts** (`src/styles/seg-responsive.css`, loaded after `seg-overlays.css`): *wide* has both panels beside
  the canvas, each collapsible from its handle; *compact* (`≤ 900 px` wide or `≤ 480 px` tall — phones, small
  tablets, landscape phones) makes them drawers that start closed, one open at a time, Esc closes. The breakpoint
  string lives twice — `COMPACT_QUERY` in `src/seg-operator-panel.ts` and the `@media` in the CSS — and
  `scripts/tests/responsive-shell.test.mjs` fails if they drift.
- **Panel handles** (`#collapse-left` / `#collapse-right`) are children of `#main`, not of the panels: a scrolling
  panel clips its own children.
- **Fixed bottom notes** (energy / field / charge disclaimers) stack inside `#lab-disclaimers`; do not give a new
  one its own `position: fixed`.
- **Notices** (`src/lab-notice.ts`): `showLabNotice(text, 'info' | 'warn' | 'error', { id, sticky })` for anything the
  person should know that used to be a console warning (unknown `?mode=`, undecodable `#lab2=`, renderer starting).
  Say what happened and what the app did instead, in one sentence.
- **Focus camera** backs off on a narrow canvas (`MultiDeviceCamera.fitOffset`); a SEG layout's own framing is
  applied by `applySegFraming` on both renderers.
- **Floors:** body text ≥ 11 px, controls ≥ 24 × 24 px, text contrast ≥ 4.5 : 1 (disabled controls exempt).

## Key modules (roles, not line counts)

| Module | Role |
|--------|------|
| `src/main.ts` | Renderer bootstrap, window control API, WASM badge, operator/diagram init |
| `src/session/lab-session.ts` | Shared lab host: operator, WASM plant, mode, energy network, twin, telemetry |
| `src/session/session-clock.ts` + `src/timeline/*` | Pause / step / slow motion (both renderers; a backend simulates on `session.clock.frame(wallDt)`, only the camera keeps wall time). Lazy chunk: rewind ring buffer, branch with ghost trace, transport bar — [`TIMELINE.md`](./TIMELINE.md) |
| `src/frame-clock.ts` | `onFrame(fn, { hz, signal })` — the one clock UI panels repaint on, ticked by `LabSession.publishFrame`. New panels subscribe here (and unsubscribe when hidden) instead of running their own `requestAnimationFrame` loop |
| `src/multi-device-visualizer.ts` | WebGPU backend: devices, pipes, bloom, frame encode, glTF |
| `src/visualizer/*.ts` | Named WebGPU collaborators (not prototype mixins) |
| `src/webgpu-manager.ts` + `src/webgpu-init/*` | Single adapter/device/canvas/depth path: `adapter.ts` (request + feature/limit negotiation), `canvas.ts` (sizing + `configure`), `device-lost.ts` (hooks + reload overlay); the manager owns `init()` / `reinit()` |
| `src/pipeline-layout-cache.ts` | Shared bind-group layouts + pipelines |
| `src/device-instance.ts` + `devices/*` | Per-device update/render mixins, registry plugins, `device-config.ts` |
| `src/devices/device-draw.ts` + `quanta/*-draw.ts` | Lazy drawing per bench (mesh, effects, CPU particle path), one chunk each — [Add a bench](#add-a-bench) |
| `src/session/wasm-plant-hooks.ts` | Per-bench half of the C++ plant hand-over (write-back + knobs), used by the main thread and the plant worker |
| `src/energy-pipe.ts` | Overview Bézier energy transfer (visual; `EnergyNetwork` in `renderers/shared/`) |
| `src/performance-profiler.ts` | FPS, optional GPU timestamps, per-device CPU times; hands frame times to `src/auto-quality.ts` (load vs capped display, dynamic resolution — [`PERFORMANCE.md`](./PERFORMANCE.md#auto-quality)) |
| `src/sim-rate-controller.ts` | Speed mult / substeps; couples to quality under load |
| `src/telemetry-hub.ts` | Single telemetry write path for gauges / operator |
| `src/analysis/*` | Recorded runs → analysis panel: run store + button in the entry chunk; uPlot panel (time / X–Y / spectrum, fits, CSV / PNG export) lazy-loaded by `window.openAnalysis()`; FFT chore in `src/gpu-chores/fft*.ts` — [`ANALYSIS.md`](./ANALYSIS.md) |
| `src/experiments/*` | Scripted experiments (`*.experiment.json`): validator, knobs, one interpreter for the live runner (`LabSession.experimentClock`, session clock) and the offline bench (worker / Node, every plant), sweeps on a worker pool, panel + `window.lab.runExperiment` — [`EXPERIMENTS.md`](./EXPERIMENTS.md) |
| `src/circuit/*` + `src/circuit-ui/*` | Circuit Lab (#256): netlist documents → packed solver netlist (`netlist.ts`), catalog bench-port drivers (`ports.ts`), `CircuitHost` (one exchange per substep, energy books, scope, `circuit.*` keys), SPICE import / export; the wiring view, scope and meters are a lazy chunk. The solver is C++ only (`cpp/src/circuit/`, `CircuitSim`) — no TS mirror; without `sim_core.wasm` the view is read-only — [`CIRCUIT.md`](./CIRCUIT.md), ADR-0018 |
| `src/lab-mode.ts` | Showroom / Lab / Twin preset bundle: `planLabMode()` (pure, tested) + header control |
| `src/setpoint-sliders.ts` | Generates per-bench setpoint sliders from the catalog `setpoints` block |
| `src/focus-live-region.ts` | Polite live region: lab mode + one headline number on focus change |
| `src/seg-operator-state.ts` | Authoritative SEG plant (drive, RPM, V/I/P) |
| `src/seg-layout.ts` | Layout presets (Searl / Roschin / legacy) — data-driven roller counts |
| `src/seg-kinematics.ts`, `src/seg-coil-layout.ts` | SEG roller motion from the session's one phase; coil ring and pickup law — [`SEG_GEOMETRY.md`](SEG_GEOMETRY.md) |
| `src/physics/seg-magnetics.ts`, `seg-roller-plant.ts`, `seg-hold.ts`, `src/seg-hold-panel.ts` | SEG magnet force, the roller plant (≡ `cpp/src/plant/seg_rotor.*`), its readings, and the Magnetic hold panel with the force arrows (`seg-force-arrows.ts`) — ADR-0024 |
| `src/assets/scene/scene-node.ts` | Formal scene graph node (ADR-0005) |
| `src/assets/gltf/*` | Hand-rolled glTF loader + lazy **per-device** prop registry — [`GLTF_ASSETS.md`](./GLTF_ASSETS.md) |
| `src/physics/fdtd-tmz.ts` | 2D TM_z Yee kernel + material map (CPU reference for `test:fdtd`) — ADR-0010/0012 |
| `src/devices/quanta/fdtd-slice-pass.ts` | WebGPU wave-slice pass (pulse-coil focus, lazily built) |
| `src/fdtd-heatmap-overlay.ts` | WebGL2 64² CPU micro-grid readout of the same kernel — ADR-0012 |
| `src/physics/field-{sources,eval,builders,bench,volume,probe,pack,particles}.ts` | Magnetostatic field from catalog `fieldSources` rows: packed sources, exact kernels (WGSL twin `shaders/common/field-sources.wgsl`), per-bench builders, CPU probe + record keys, pass policy / uniform packing, particle time scaling — ADR-0017 |
| `src/visualizer/field-volume-{pass,drive}.ts` | WebGPU field volume (n³ texture, tracer, slice, iso, Boris particles, GPU probe), lazily built; frame-graph pass + lifetime `field-volume` |
| `src/fluids/mpm-{params,cpu,seed,boundary,solver}.ts` | MLS-MPM liquid solver (ADR-0022): SI parameters and fixed-point scales, the CPU reference the WGSL is tested against (not a runtime fallback), deterministic seeding, solids as a signed-distance field, the WebGPU host (`MpmSolver`; layouts `mpm` + `mpmIo`; passes `mpm-{p2g,grid,g2p,emit,probe,export}.wgsl`) — [`FLUIDS.md`](./FLUIDS.md) |
| `src/fluids/heron-liquid.ts` + `src/visualizer/heron-liquid-{pass,runtime}.ts` | Heron's fountain on that solver: the scene (box, nozzle, draining tray and step per layout preset, SI); the gate (`-pass`: which tier, the lab mode's say, the profiler's step-down — stays in the WebGPU chunk); and the pass that owns the solver in Heron focus, feeds it `heronVExit`, publishes `heronJetHeightM`, and hands its export to the bench's particle draw (`-runtime`: a chunk of its own with `fluids/*` and `fluids/mpm-shaders.ts`, imported on first Heron focus; `check:entry-chunk` fails if any of it is back in the WebGPU chunk). `?fluid=` picks the tier |
| `src/physics/{kelvin-dropper,ring-field}.ts` + `src/kelvin-layout.ts` + `src/fluids/kelvin-liquid.ts` + `src/visualizer/kelvin-liquid-{pass,runtime}.ts` | Kelvin's dropper. The drop physics shared by both renderers (Rayleigh–Plateau size and rate, induced charge under the Rayleigh limit, the four conductors, the landing-share window, the WebGL2 CPU drops and the stand-in train); the field of a ring of point charges (the solver's `fieldAt` in TS); where the apparatus stands (meshes, camera, drops and conductors all read it); the solver scene (one particle = one drop, column sinks under the mouths); the gate, and the pass that owns the solver in Kelvin focus, sets the conductors to the plant's voltage each frame and writes the share that landed to `kelvinCollectionEff` (`-runtime`: in the liquid chunk) |
| `src/physics/mhd-duct.ts` + `src/fluids/mhd-slice{,-cpu,-solver,-shaders}.ts` + `src/visualizer/mhd-slice-{pass,runtime}.ts` | The MHD duct. The plant's derived balance (wall friction from the Hartmann profile, braking from the circuit, the exact step); the lattice-Boltzmann slice — sizes and units, the CPU twin the WGSL is tested against, the WebGPU host (layouts `mhdSlice` + `mhdSliceDraw`; passes `mhd-slice-{lbm,phi,draw}.wgsl`); the gate, and the pass that owns the solver in MHD focus, feeds it the plant's field and speed and draws the panel (`-runtime`: in the lazily loaded chunk) |
| `src/thermal/ir-{view,legend}.ts` + `shaders/common/ir-view.wgsl` | The IR view (`?thermal=1`): the ramp and its fixed scale, the two lumped bodies (pulse-coil winding, drop-tube wall) and which bench has a thermal model at all, the per-bench code written into the last vec4 of each material block (`device-uniforms.ts`) and read by `roller-`, `seg-enhanced-`, `coil-`, `core-` and `particle-frag.wgsl`; `u_thermal` on WebGL2; the legend |
| `src/fluids/fluid-surface{,-shaders}.ts` + `src/visualizer/fluid-surface-pass.ts` | The liquid as a screen-space surface (`medium` tier up): optics per look, splat and filter sizes, the uniform block and the filter's CPU twin; the frame-graph pass `fluid-surface` (splat depth + thickness, narrow-range filter, composite over the scene colour) and its targets' lifetime. In the liquid chunk; pipelines from `pipeline-layout/factories/fluid-surface-pipelines.ts` |
| `src/field-panel.ts` | Field panel on both renderers: probe readout ("simulated, not metrology"), slice / iso / particle controls, CPU \|B\| slice on WebGL2 and below `medium` |
| `src/audio/*` | Lab sonification: pure telemetry→parameter mapping, Web Audio graph, header mute badge — [`LAB_AUDIO.md`](./LAB_AUDIO.md) |
| `src/classroom/*` | Classroom delivery (lazy chunk from `main.ts`): service-worker registration + "Update available" prompt, Record control, lazy recorder (`window.recordBench`) — [`CLASSROOM.md`](./CLASSROOM.md) |
| `src/app-error.ts`, `<script id="error-boundary">` in `src/index.html` | The error boundary: uncaught errors / rejections / failed lazy chunks show a message with Reload; `reportAppError()` for handled-but-visible failures — [`PERFORMANCE.md`](./PERFORMANCE.md#error-boundary) |
| `src/debug-panel-entry.ts` | Opens the WebGPU performance panel on **Ctrl+Shift+D** / `window.openDebugPanel()`; the panel itself is a lazy chunk |
| `scripts/perf.mjs`, `scripts/lib/perf-lib.mjs` | `npm run test:perf`: load / per-view FPS / memory / soak against a served production build — [`PERFORMANCE.md`](./PERFORMANCE.md) |
| `src/benchmark/*` | **Run benchmark** in Graphics settings / `window.runBenchmark()` (lazy chunk): every view at each fixed tier, table, JSON — [`PERFORMANCE.md`](./PERFORMANCE.md#run-benchmark) |
| `scripts/vite-plugin-precache.mjs` | Build step: writes `dist/sw.js` (precache list + content-hash version) from `src/classroom/sw-template.js` — [`CLASSROOM.md`](./CLASSROOM.md) |
| `src/camera-controller.ts` + `camera-touch.ts` / `camera-gestures.ts` | Camera input: mouse inline; touch / pen (orbit, pan, pinch, double-tap focus) in a lazy chunk — [`CLASSROOM.md`](./CLASSROOM.md#touch-camera) |
| `src/wasm/seg-physics-bridge.ts` | Optional WASM step + zero-copy views |
| `src/hardware-bridge.ts` / `hardware-panel.ts` | Hardware twin protocol + panel (**experimental**) |
| `src/hardware-transport.ts` + `{serial-line,bluetooth-uart,webusb-cdc}-transport.ts` | Interchangeable twin links: mock / serial / BLE NUS / WebUSB CDC — [`hardware_connection.md`](./hardware_connection.md) |
| `src/renderers/shared/*` | CPU particle + plant steps for both backends |

---

## Hardware & firmware (experimental)

| Piece | Status |
|-------|--------|
| `src/hardware-bridge.ts` + panel | **Experimental** — mock works (`?mockHardware=1`); Serial / BLE / WebUSB depend on browser + device |
| Transports | `serial` (reference), `bluetooth` (Nordic UART, ~20 Hz), `usb` (CDC-ACM, only if Serial can't see the board), `mock`. Unsupported links are disabled in the panel, not hidden |
| `firmware/seg-driver/` | **Experimental** Arduino-style coil/sensor sketch, line protocol v3 (v1 lines + a `V3` hello, then `S t=<µs>` samples); Uno / Mega / ESP32 pin maps; on-board BLE opt-in (`SEG_BLE=1`, NimBLE 2.x) — its link plumbing is host-tested, the radio glue is **not compile-checked or benched**. Not required for the web app — [`firmware/seg-driver/README.md`](../firmware/seg-driver/README.md) |
| Twin estimator / calibration | EKF estimate mode, one-click Calibrate, `twinProfile` share field — sim_core `TwinEstimator` / `TwinSysId` + `src/twin/`; reads only, never commands a coil ([ADR-0019](./adr/0019-calibrated-twin.md)). `npm run test:twin` |
| Safety | Disconnect **and transport switching** coast coils on every link; a dropped link leans on the firmware watchdog. `npm run test:transports` pins this (v1, v2 and v3 boards) |
| Lock-on test | `npm run test:firmware-safety` compiles the sketch's safety core + `setup()`/`loop()` with the host C++ compiler and checks watchdog / DC cap / bounded brake / wired pins every simulated ms. **By hand, never CI**; no compiler → SKIPPED |

Do not present firmware as production-ready or as a CI dependency. The visualizer runs fully without hardware.

---

## Commands & CI

```bash
npm run dev           # Vite → http://localhost:5173/
npm run build:site    # vite build (uses committed WASM)
npm run build         # wasm:build + build:site (needs emcc / EMSDK)
npm run typecheck     # tsc --noEmit (TS) + tsc -p tsconfig.js.json (checkJs: renderers/webgl2, seg-geometry)
npm run lint          # ESLint flat config (tools/lint/), typed rules on src/**/*.ts
npm run test:unit     # node --test scripts/tests/*.test.mjs (one summary); test:coverage adds a report
npm run check:wgsl    # extract includes → naga
npm run check:post    # CPU↔WGSL post contracts
npm run validate      # scripts/validate.mjs: codegen, then typecheck + lint + check:* + wasm:native in parallel,
                      #   test:unit once native is built; runs every step, prints pass/fail + seconds per step
npm run wasm:native   # g++ smoke test, no Emscripten
npm run wasm:native:san  # sim_core_test under ASan + UBSan (skips if no sanitizer runtime)
npm run test:plant-worker # LabSession ⇄ plant worker contract (Node worker_threads)
npm run test:coupling     # field / charge / energy-graph buses (ADR-0011, ADR-0013)
npm run test:home-mobility # home ↔ scooter transfer: a full day conserves energy, rewind / snapshot / link / CSV (ADR-0023)
npm run test:energy-bus # the home AC bus with N members: acPort validation, balance, one clock, join / leave (ADR-0023)
npm run wasm:build    # scripts/build-wasm.sh
```

| Workflow | What |
|----------|------|
| `.github/workflows/static.yml` | typecheck + `build:site` → Pages |
| `.github/workflows/validate.yml` | `npm run validate` in full (`REQUIRE_NAGA=1`; fails on a dirty tree after codegen), site build, ASan/UBSan native job, Playwright. New gates go in the `validate` script, never as a separate workflow step |
| `.github/workflows/build-wasm.yml` | WASM rebuild when `cpp/`, `src/wasm/`, `generated/*.h`, `generated/sim-core-exports.json`, `physics/` or the build/codegen scripts change; `test:wasm-abi`, `test:snapshots`, `test:analysis`, `test:experiments`, `test:experiments:live`, `test:fdtd`, `test:twin`, `test:twin-snapshot` on the **fresh** `.wasm` (+ `test:golden` / `test:integrators`, which are TS ⇄ native C++), then the size / bench check against `cpp/bench-baseline.json` |

---

## Performance (overview)

- Auto-quality scales particles; overview applies **view LOD** (`renderers/shared/view-lod.ts`).
- **Per-device particle budgets** by quality tier live in `devices/particle-budgets.ts`
  (plugins default lower than SEG/core; `resolveScaledParticleCount` caps draws).
- Overview **mesh LOD ladder**: `full → simplified → proxy → skip` via `getMeshDrawDetail`
  (non-SEG cylinder instance prefix; SEG still uses layout `decimateCount` + roller cull).
- Frustum skip uses `getOverviewCullOpts` sized for the **20 m** plugin layout ring
  (`layout-packer` / registry `applyAutoLayout({ radius: 20 })`).
- Energy-pipe particle counts follow `qualityTier` (`resolvePipeParticleBudget`).
- Mid-tier target: overview **≥45 FPS** with all devices on — document the adapter via
  F3 debug panel (`Adapter` + `GPU Tier` + `Draw calls (est.)` + per-device CPU ms).
- Focus SEG keeps full quality relative to the quality tier.
- Post cost is also tiered when the showroom stack is present (ADR-0005 WS2) —
  particles/mesh remain the first cut; post follows on low FPS.
- Details: profiler (F3 / Ctrl+D), [`SHADERS.md`](./SHADERS.md) for WGSL cost.
- Instance cull: CPU prefix (draw first N / SEG roller half-ring) **plus** a GPU
  frustum/LOD compute pass — `shaders/passes/overview-cull-compute.wgsl` +
  `devices/overview-cull.ts` write per-device particle draw-indirect args with no CPU
  readback (ADR-0005 WS4, shipped).

---

## Testing

Playwright E2E (headless Chromium, `?renderer=webgl2`):

```bash
npm run test:e2e          # starts Vite dev server automatically
npm run dev               # or run dev manually, then: npx playwright test
```

Covers page boot, START → telemetry, mode focus, `captureCanvasFrame`, and optional `?wasmPhysics=1`
(each WASM-backed plugin device has a `setMode(id)` + plant smoke and a JS-fallback pair),
plus touch gestures and recording (`e2e/classroom.spec.js`). The offline PWA needs a
production build: `npm run test:e2e:offline` runs `e2e/*.preview.js` against `vite preview`
on port 4183 ([`CLASSROOM.md`](./CLASSROOM.md#tests)).
CI: `validate.yml` job **Playwright (WebGL2)** on PRs (both suites).

The WebGPU renderer is tested too (#258, [`WEBGPU.md`](./WEBGPU.md#how-the-gpu-is-tested)):

```bash
npm run test:pipelines    # Dawn in Node: every pipeline compiles, on a software Vulkan adapter
npm run test:gpu-golden   # Dawn in Node: compute passes vs their CPU twins
npm run test:e2e:webgpu   # headed Chromium on SwiftShader (xvfb-run added when no display)
```

The first two are in `npm run validate` and skip with a notice when there is
no adapter (`REQUIRE_GPU=1` fails instead). The third is the CI job
**Playwright (WebGPU, headed SwiftShader)**: boot, all 18 benches, the
`high`-tier passes, device loss, and report-only image baselines.

Manual / agent checks:

1. `?renderer=webgl2` — START plant, non-zero telemetry, mode focus buttons.
2. WebGPU — same + bloom/flux where quality allows. A software adapter runs
   it (that is what CI does) but boots at the `low` tier without IBL or SSR;
   judging the showroom look still needs a real GPU.
3. `npm run validate` before merge when touching physics/shaders/native (it includes `npm run test:lab-mode`: preset precedence, setpoint ranges vs plant constants, plants honouring a pin, announcement text).
4. **Per-device CAD props** (WebGPU focus only — WebGL2 skips them): focus the
   bench and look for `[gltf] <view> CAD props ready: …` in the console. To see
   one prop on its own, `?gltfHousing=0&gltf<Prop>=1`. `npm run test:props`
   covers the registry, the byte budgets and the winding off-GPU;
   [`GLTF_ASSETS.md`](./GLTF_ASSETS.md) has the per-bench table.
5. Agent hooks (both renderers): `window.getRendererInfo()`, `window.captureCanvasFrame({ flipY: true })`, `window.currentRenderer`. WebGPU also has `window.__gpuErrors` and `multiVisualizer.frozenTime`.

---

## Doc index

| Doc | Topic |
|-----|--------|
| [`adr/`](./adr/) | Architecture decision records |
| [`SHADERS.md`](./SHADERS.md) | WGSL includes, particle layout, naga, post stack |
| [`BINDINGS.md`](./BINDINGS.md) | Bind group contracts |
| [`WEBGPU.md`](./WEBGPU.md) | Adapter/device/context |
| [`WEBGL2.md`](./WEBGL2.md) | Fallback parity gaps |
| [`TELEMETRY.md`](./TELEMETRY.md) | TelemetryHub |
| [`ANALYSIS.md`](./ANALYSIS.md) | Analysis panel: recorded runs, fits, FFT chore, exports ("Simulated — not metrology") |
| [`adr/0017-field-volume.md`](./adr/0017-field-volume.md) | Field volume: catalog sources, kernels, consumers, probe keys, WGSL-on-CPU golden |
| [`CIRCUIT.md`](./CIRCUIT.md) | Circuit Lab: teacher links, wiring view, elements, bench ports, energy books, `circuit.*` experiment keys, SPICE, limits ([ADR-0018](./adr/0018-circuit-lab.md)) |
| [`CHALLENGES.md`](./CHALLENGES.md) | Challenge mode: goals on a bench, predict-then-observe, format, progress, classroom reports |
| [`EXPERIMENTS.md`](./EXPERIMENTS.md) | Scripted experiments: format, knobs, live vs offline clock, sweeps, tour `run`, reference experiments |
| [`FLUIDS.md`](./FLUIDS.md) | Fluid and thermal benches: what is solved vs drawn, units and scale, limits (MHD Hartmann profile so far) |
| [`TIMELINE.md`](./TIMELINE.md) | Pause / step / slow motion, rewind up to 300 s, branch from a past moment; what is not recorded |
| [`SNAPSHOTS.md`](./SNAPSHOTS.md) | Plant snapshots: `state` blocks, `plantSave` / `plantLoad`, `window.lab.captureSnapshot`, replay take-over |
| [`LIGHTING_RIG.md`](./LIGHTING_RIG.md) | Lighting looks + post quality gates |
| [`GLTF_ASSETS.md`](./GLTF_ASSETS.md) | SceneNode + glTF CAD props |
| [`DEVICE_GALLERY.md`](./DEVICE_GALLERY.md) | Devices & plugins |
| [`SEG_EXPLAINER.md`](./SEG_EXPLAINER.md) | Guided learning / share links |
| [`LAB_CONFIG.md`](./LAB_CONFIG.md) | LabConfig schema, precedence, `#lab2=` links, `.lab.json`, `window.lab` |
| [`CLASSROOM.md`](./CLASSROOM.md) | Offline PWA + update prompt, touch gestures, video recording |
| [`PERFORMANCE.md`](./PERFORMANCE.md) | Load cost, bundle budgets, FPS, memory / soak, error boundary, edge-case table, `npm run test:perf` |
| [`LAB_AUDIO.md`](./LAB_AUDIO.md) | Lab sonification (`?audio=1`) |
| [`EMBED.md`](./EMBED.md) | `?embed=1` postMessage protocol + origin allowlist, teacher console (`BroadcastChannel('seg-lab')`), `embed-demo.html` |
| [`hardware_connection.md`](./hardware_connection.md) | Twin protocol |
| [`../cpp/README.md`](../cpp/README.md) | WASM core |
| [`../CLAUDE.md`](../CLAUDE.md) | Short agent checklist (keep in sync with this file) |

---

## Future / north star

Long-range product shape (**Showroom / Lab / Twin**) is tracked in
[**ADR-0005**](./adr/0005-showroom-lab-twin-epic.md): formal `SceneNode` + glTF CAD,
cinematic WebGPU post, optional hardware twin, multi-device performance headroom.
Do **foundation** issues first (WASM, TS, energy network, shader CI); treat ADR-0005
as the graphics/content epic once the plant stays maintainable.

---

## Add a bench

A JS-only bench is three things, and no file outside them learns its id
(`scripts/tests/device-plugin-contract.test.mjs` runs a made-up one through
both renderers and fails on a new per-id branch):

1. **Catalog row** — `physics/devices.json`, then `npm run codegen:catalog`
   ([`MODE_MATRIX.md`](./MODE_MATRIX.md#how-to-add-a-device)).
2. **Plugin** — a `DevicePlugin` (`src/devices/types.ts`) in `src/devices/quanta/`,
   registered in `quanta/index.ts`:

   | Field | What it owns |
   |-------|--------------|
   | `description` | what the info panel says on focus |
   | `controlsPanelId` | its own controls in `index.html`, shown only in focus |
   | `createPhysicsState` / `stepPhysics` | the JS plant |
   | `particleUniforms` | `physics0..3` for the shader path **and** its CPU twin |
   | `material`, `seedParticle`, `flowPathCount` | glow, starting positions, flow parcels (all optional) |
   | `loadDraw` | `() => import('./<bench>-draw')` |

   `<bench>-draw.ts` exports `mesh`, `updateEffects` and `particlePosition`
   (`DeviceDrawModule`). It is its own chunk, fetched on first draw by
   `src/devices/device-draw.ts`; until it lands the bench is a pad. Import it
   nowhere else — `check:entry-chunk` fails if it reaches the entry or WebGPU chunk.
3. **Shader path** — a `pos<Bench>` function and its `MODE_*` line in
   `passes/particle-compute.wgsl`; `particlePosition` is the same path on the CPU.

A bench with a C++ plant (`wasmMode` set) also needs a row in
`src/session/wasm-plant-hooks.ts`: what the plant writes back, which knobs it
reads. The four oldest benches (`seg`, `heron`, `kelvin`, `solar`) draw through
renderer-specific code instead, keyed in `renderers/webgl2/core-benches.js` and
`devices/core/core-uniforms.ts`; a new bench should not need a row in either.

## Graphics work: start in WebGL2

1. **Iterate at `?renderer=webgl2`.** GLSL is easier to debug than WGSL, and
   Playwright can read pixels with `window.captureCanvasFrame()`.
2. **Share state.** Particle arrays, roller positions and constants come from
   `src/renderers/shared/` and `ValidatedConstants.ts`; do not duplicate the simulation.
3. **Port to WGSL** (`src/shaders/`) once it looks right.

| WebGPU | WebGL2 |
|--------|--------|
| `passes/particle-compute.wgsl` | `shared/particle-physics.ts` + each bench's `particlePosition` |
| Storage buffers | `Float32Array` + `bufferSubData` |
| Bind groups | Uniforms + attribute divisors |
| `drawIndexed` + `firstInstance` | `drawElementsInstanced` + per-draw instance ranges |

What a change is judged on: does it make the device easier to understand, does
it look good, can the visitor interact with it, and is the physics still honest.

## Extension points

- **New apparatus:** [Add a bench](#add-a-bench). Do not add a fourth magic map.
- **New liquid bench:** a `fluid` block on its catalog entry (budgets per solver tier, draw mode, what WebGL2 draws instead, what is idealised — `scripts/lib/catalog-fluid.mjs`, [`FLUIDS.md`](./FLUIDS.md)); a scene in `src/fluids/<bench>-liquid.ts` sized from `DEVICE_FLUIDS`; a gate + lazy runtime pair in `src/visualizer/` with its own frame-graph lifetime; a golden for the scene. `scripts/tests/catalog-fluid.test.mjs` fails a block no pass owns.
- **New operator slider for a bench:** a `setpoints[]` row on its catalog entry (no `index.html` edit); make the plant read the `stateKey` (null/NaN = unset), add the field to `renderers/shared/device-physics.ts`, and cover it in `scripts/tests/lab-mode.test.mjs`.
- **New shader pass:** `.wgsl` in `passes/` + layout name in `pipeline-layout/` + BINDINGS row + `check:wgsl` (+ `check:post` if CPU struct).
- **New plant mode in WASM:** next `reservedWasmModes` slot in the catalog, then `cpp/src/sim_core.*`. Bridge `setMode` takes a device **id**, not `shaderMode`.
- **A bench on the home AC bus:** an `acPort` on its catalog row and a `BusMember` in `src/mobility/` — only for a plant that closes its own energy balance ([ADR-0023 → Add a member](./adr/0023-home-mobility-transfer.md#add-a-member)).
- **Energy coupling:** pipes are visual today; physical network intent is ADR-0004.

## Code style (short)

- ES modules; async WebGPU init. Import extension convention: see "Import style" above.
- Prefer explicit WGSL types and documented bindings over `layout: 'auto'`.
- Physics numbers: [`physics/constants.json`](../physics/constants.json) → codegen ([`docs/PHYSICS_CONSTANTS.md`](PHYSICS_CONSTANTS.md)). Device identity: [`physics/devices.json`](../physics/devices.json) → `npm run codegen:catalog` ([`MODE_MATRIX.md`](MODE_MATRIX.md)); a plant's `integrator` / `ode` block → `generated/plant-ode.{h,ts}` ([`INTEGRATORS.md`](INTEGRATORS.md)). JS ⇄ WASM surface: [`cpp/abi.json`](../cpp/abi.json) → `npm run codegen:wasm-abi` ([`WASM_ABI.md`](WASM_ABI.md)). Layout presets stay in `seg-layout.ts`.
