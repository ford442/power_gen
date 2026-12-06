# SEG WebGPU Visualizer

Real-time multi-device physics lab centered on the Searl Effect Generator (SEG), with Heron, Kelvin, solar/LED, Peltier, MHD, and plugin apparatuses.

**Contributor guide:** [`docs/AGENTS.md`](docs/AGENTS.md) (entry point, query params, language roles). **ADRs:** [`docs/adr/`](docs/adr/).

**Live Demo:** https://ford442.github.io/power_gen/

> **Note:** The old URL `https://ford442.github.io/seg-webgpu-visualizer/` now redirects here (see [ford442/seg-webgpu-visualizer](https://github.com/ford442/seg-webgpu-visualizer)).

Default boot **requires WebGPU**. GPU-less / agent path (explicit opt-in): [open with `?renderer=webgl2`](https://ford442.github.io/power_gen/?renderer=webgl2)

## Preview

| SEG | Heron's Fountain | Kelvin's Thunderstorm | LEDs + Solar |
|-----|------------------|----------------------|--------------|
| ![SEG](docs/images/seg-overview.png) | ![Heron](docs/images/heron-mode.png) | ![Kelvin](docs/images/kelvin-mode.png) | ![Solar](docs/images/solar-mode.png) |

**Multi-device overview** (all devices + energy pipes):

![Multi-device overview](docs/images/multi-device.png)

*Screenshots use the WebGL2 fallback (`?renderer=webgl2`) for broad browser compatibility.*

## Features
- **Multi-device dashboard** — overview with energy pipes, or focus any registered apparatus
- SEG: three concentric rings of instanced magnetic rollers; RK4 flux lines (WebGPU); layout presets
- GPU particles (10k–50k scaled by quality) via WGSL compute; CPU fallback on WebGL2
- **Plant models (honest fidelity):** SEG and Heron/Kelvin/solar lead; the Peltier bench is a resolved 1-D thermoelectric cooler and the MHD duct draws the analytic Hartmann profile (docs/FLUIDS.md); Quanta plugins (maglev, homopolar, Halbach, pulse-coil, transformer) vary — transformer has a WASM coupled-inductor ODE (`?wasmPhysics=1`) plus JS phasor fallback; see [`docs/AGENTS.md`](docs/AGENTS.md) device table
- Interactive orbital camera (drag to rotate, scroll to zoom)

## Future Plans
- **Quanta Magnetics catalog (shipped):** [Magnetic Levitation](docs/DEVICE_GALLERY.md#maglev), [Homopolar Generator](docs/DEVICE_GALLERY.md#homopolar), [Halbach field visualizer](docs/DEVICE_GALLERY.md#halbach-viz), [pulse-coil](docs/DEVICE_GALLERY.md#pulse-coil), [Mutual Induction / transformer](docs/DEVICE_GALLERY.md#transformer) — see gallery for literature and screenshots
- Further classroom apparatus candidates (Quanta product twins) only when a fidelity pass is scoped; Van de Graaff, the Hall bench, the [Lorentz rail sled](docs/DEVICE_GALLERY.md#lorentz-sled), the [Thomson jumping ring](docs/DEVICE_GALLERY.md#jumping-ring) and the [Lenz drop tube](docs/DEVICE_GALLERY.md#drop-tube) have shipped
- Hardware bridge hooks for Quanta product twins when specs are available

**SEG Explainer** (shipped): [guided tour](docs/SEG_EXPLAINER.md), B-field experiments, shareable `#lab=` URLs, classroom mode — sidebar **SEG Learning**.

See the [Device Gallery](docs/DEVICE_GALLERY.md) for screenshots and literature links.

## Browser Support
- **WebGPU (default, required):** Chrome/Edge 113+ with WebGPU enabled. HTTPS or localhost. Probe fail → **hard-fail** UI (`window.webgpuProbe`); **no** automatic WebGL2.
- **WebGL2 (explicit opt-in only):** `?renderer=webgl2` for agents / CI / GPU-less VMs. Not used as a silent rescue path.

## WebGL2 opt-in renderer

In-tree WebGL2 path for Playwright and no-GPU VMs. **Not** auto-selected when WebGPU fails.

### Enable WebGL2 mode

| Method | Example |
|--------|---------|
| URL parameter | `?renderer=webgl2` (**required** for opt-in) |
| Browser console | `setRenderer('webgl2')` then reload |
| Global (dev) | `window.DEBUG_RENDERER = 'webgl2'` before load |

`localStorage` webgl2 is **ignored** for default boot (prevents silent fallback). Switch back: `?renderer=webgpu`.

### Debug keys (WebGL2 only)

| Key | Action |
|-----|--------|
| `W` | Wireframe overlay |
| `P` | Cycle particle debug (glow → ID/phase → velocity heat) |
| `N` | Normal debug coloring |
| `Space` | Pause / resume simulation |
| `.` | Single simulation step |
| `[` / `]` | Slow-motion factor |

### Agent / CI hooks

```js
window.currentRenderer          // 'webgpu' | 'webgl2'
document.querySelector('#gpuCanvas').dataset.renderer
// WebGL2:
window.captureCanvasFrame({ flipY: true })  // RGBA pixels + view
window.getRendererInfo()        // fps, view, telemetry snapshot, intentionalGaps
window.setMode('seg')           // focus device (both renderers)
// START via UI or: window.segOperator.start()
```

WebGL2 parity notes: [`docs/WEBGL2.md`](docs/WEBGL2.md).
## Architecture

Single client-side app under `src/` (Vite root). No dual legacy tree.

| Path | Module | Backend |
|------|--------|---------|
| Primary (default) | `MultiDeviceVisualizer` | WebGPU (required) |
| Opt-in | `WebGL2MultiDeviceVisualizer` | WebGL2 (`?renderer=webgl2` only) |

`src/main.ts` is bootstrap + window API only. Shared CPU physics/geometry lives in
`src/renderers/shared/`. Agent/dev details: [`docs/AGENTS.md`](docs/AGENTS.md)
(query-param matrix, language roles, device fidelity). Decisions: [`docs/adr/`](docs/adr/).
WebGPU adapter/device setup: [`docs/WEBGPU.md`](docs/WEBGPU.md).

## Local Development
```bash
npm install
npm run typecheck   # TypeScript physics/integration layer
npm run validate    # typecheck + lint + native C++ + node:test suites + WGSL (naga optional), per-step table
npm run test:e2e    # Playwright E2E (WebGL2; auto-starts dev server)
npm run dev         # http://localhost:5173/  (Vite https: false; localhost is OK for WebGPU)
# WebGL2: http://localhost:5173/?renderer=webgl2
# WebGPU: http://localhost:5173/
```

### Build scripts

| Command | When to use |
|---------|-------------|
| `npm run build:site` | **Default** — Vite → `dist/` using committed WASM under `src/wasm/sim-core/` |
| `npm run build` | Full rebuild: recompile WASM (needs `emcc`) then site |
| `npm run wasm:build` | WASM only via `scripts/build-wasm.sh` (`emcc` on PATH or `EMSDK=...`) |
| `npm run wasm:native` | C++ smoke test (g++, no Emscripten) |
| `npm run check:wgsl` | Offline WGSL check with `naga` if installed |

Vite toolchain packages (`esbuild`, `rollup`, …) come **transitively** from `vite`; they are not direct dependencies.

## Deployment (GitHub Pages)

| URL | Serves |
|-----|--------|
| https://ford442.github.io/power_gen/ | **production** — `production` in [`config/release.json`](config/release.json), or the newest `v*` tag |
| https://ford442.github.io/power_gen/preview/ | **preview** — the newest verified `main` commit |

`<url>/version.json` (and `<meta name="build-sha">`, `window.getRendererInfo().build`) says which commit a page is.

[`.github/workflows/static.yml`](.github/workflows/static.yml) deploys only commits with a **successful
[`Validate`](.github/workflows/validate.yml) run for the same SHA** (`scripts/release-resolve.mjs`). It runs when
Validate (or Build WASM) finishes on `main`, on a `v*` tag, or by hand. A merge to `main` moves **preview only**.
Production moves when you push a `v*` tag, edit `config/release.json`, or run the workflow with `production_ref`.

After each preview deploy the **release smoke** (`npm run test:smoke`, [`docs/RELEASE.md`](docs/RELEASE.md)) runs against the
preview URL; its green `release-smoke/preview` status on a commit is required before that commit can be promoted to production.
Load cost, frame rate, memory and the failure cases are measured by `npm run test:perf` and described in
[`docs/PERFORMANCE.md`](docs/PERFORMANCE.md) (CI: the `perf` job in `validate.yml`).

### Release build

```bash
nvm use                  # Node 24 (.nvmrc); engines allow >=22.12 for development, the release build needs the pin
npm ci
npm run release:build -- --base /power_gen/
```

It fails (does not warn) on a Node version ≠ `config/toolchain.json`, a stale `sim_core.wasm`, any build warning, or
`check:bundle-budget` / `check:entry-chunk`; then moves `.map` files and `.vite/` to `dist-maps/` (kept as a CI
artifact, never deployed). Emscripten and naga (pinned in `config/toolchain.json`) are only needed to rebuild WASM / check shaders;
`scripts/build-wasm.sh` fails on another emcc.

**Hosting:** HTTPS (or localhost) for WebGPU and the service worker. No COOP/COEP (no `SharedArrayBuffer`).
`VITE_BASE_PATH` is optional; the default `./` works from any subpath. Pages cannot set headers and serves
`cache-control: max-age=600`. Production and preview share an origin, so they share `localStorage`; their service
workers have separate scopes and caches.

**One-time setup** (already done for this repo): In GitHub → Settings → Pages, set **Source** to **GitHub Actions**.

### Optional Contabo deploy

For the separate `storage.1ink.us` host, build then run `deploy.py` with a token from the environment (never commit tokens):

```bash
npm run release:build
export DEPLOY_TOKEN="your_token_from_vps"
python deploy.py
```