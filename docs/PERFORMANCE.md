# Performance and edge-case hardening

Release 4 of 5 (#281). The promise: **bounded load cost, no leaks, a measured frame rate, and
failures the user can see and recover from.** This page is the contract; the tests it names are the
proof. Where a number cannot be produced here (a real GPU, a deployed URL) it says so and says who
produces it.

| Question | Answer | Where |
|----------|--------|-------|
| How many bytes does a first visit cost, and how long to the first frame? | cold / warm / warm-with-service-worker, gated at baseline + 10 % | [Load](#load) · `npm run test:perf` |
| Which code is *not* on that path? | a budget per chunk, 5 % headroom, lazy features guarded | [Bundle budgets](#bundle-budgets) |
| How fast is each bench? | FPS and frame-time percentiles for every view | [Frame rate](#frame-rate-per-view) |
| Does it leak? | 5 cycles through every view: heap and live GPU objects | [Memory](#memory-and-the-soak) |
| What happens when something breaks? | a visible message with Reload — or a working app | [Error boundary](#error-boundary) · [Edge cases](#edge-cases) |
| Does a deploy break an open tab? | no: [service worker contract](#service-worker) | `docs/CLASSROOM.md` |

## `npm run test:perf`

```bash
npm run build:site && npx vite preview --port 4173 &
npm run test:perf -- --url http://localhost:4173/ --check        # load + per-view FPS + memory (webgl2)
npm run test:perf -- --url https://ford442.github.io/power_gen/preview/ --mode load --check
npm run test:perf -- --url <url> --project webgpu --real-gpu     # the owner's pass (see below)
npm run test:perf -- --url <url> --mode soak --soak-minutes 30   # the soak
```

It drives a **production build** — local `vite preview` or any deployed URL — with Playwright's
library API, writes `perf-results/perf.json` and `PERF.md`, and with `--check` exits 1 when a
measurement breaks its limit. `--project webgl2` is headless and needs no GPU (what CI runs);
`--project webgpu` is headed Chromium on SwiftShader (xvfb added when there is no display), or the
machine's GPU with `--real-gpu`. Every option is listed at the top of `scripts/perf.mjs`; the
arithmetic and the gates are in `scripts/lib/perf-lib.mjs` and tested without a browser by
`scripts/tests/perf.test.mjs`.

### Load

Three scenarios, each the median of `--runs` (default 3) after one thrown-away warm-up load (the
browser's own first start is not the app's):

| Scenario | What it is |
|----------|-----------|
| `cold` | empty cache, no service worker: what a first visitor pays |
| `warm` | the same browser again, HTTP cache populated, no service worker |
| `warm-sw` | a second visit once the service worker has installed and finished its precache |

Per scenario it records **transfer** and **time to first frame**, plus the five heaviest responses
(`PERF.md`) and every response (`perf.json` → `load.<scenario>.responses`). To see what a change added
to the boot, diff that list between two builds.

- **Transfer** is *gzip-equivalent kilobytes*: a text-like body (JS, CSS, HTML, JSON, WASM, SVG)
  counts as its gzip size whether or not the server compressed it, anything else as the bytes that
  crossed the wire, a 304 or a cache hit as its headers. So `vite preview` (which does not
  compress) and GitHub Pages (which does) give the same number, and turning on brotli does not move
  a baseline. It covers everything fetched until two seconds after the first frame.
- **Time to first frame** is `performance.now()` at the *second* animation frame after the renderer
  came up (`window.currentRenderer` and `multiVisualizer` set): the first frame the app painted,
  measured from navigation start. It is wall-clock on one machine, so it is only comparable with a
  time from the same machine.

**The gate** (`--check`, tolerance `--tolerance 0.10`):

| Measurement | Limit | Why this way |
|-------------|-------|--------------|
| transfer, each scenario | baseline + 10 % (+ 1 kB: a 304's headers vary by a few bytes) | deterministic: the same files, the same bytes, on any machine |
| first frame, each scenario | baseline + 10 % **on a machine that has a baseline** | a time depends on the CPU; a baseline from another CPU would be noise |
| any console / page / HTTP ≥ 400 error | none | a failing boot is not a fast one |
| a URL fetched in full twice (first visit with the worker) | none | the service worker must not download what the page already has |

`config/perf-baseline.json` holds both: `profiles.<profile>.transfer.<renderer>.<scenario>` and
`profiles.<profile>.ttff.<machine>.<renderer>.<scenario>`. The profile is `local` for a server on
this machine and `deployed` otherwise (they differ in latency and caching); the machine is a hash
of CPU model × count × platform, printed in every report. To (re)seed after an intended change:

```bash
npm run test:perf -- --url http://localhost:4173/ --mode load --runs 5 --write-baseline
npm run test:perf -- --url http://localhost:4173/ --project webgpu --mode load --runs 3 --write-baseline
```

**What is gated in CI today, and what is not.** The `perf` job in `validate.yml` gates transfer for
`webgl2` against the committed `local` baseline — that is a hard gate. **First-frame time is
report-only in CI.** GitHub's `ubuntu-latest` gives a job one of several CPU models, so the machine
hash changes from run to run (`27cdd5e8a1`, `a6b7c91e47`, …), and a coarser hash would compare times
from different CPUs. The report shows the times and says `first-frame time not gated: no baseline for
machine …`. The gate applies on a machine that keeps its CPU, such as the one that seeded the
baseline. The `deployed` profile has no baseline yet: it needs one run against the preview URL.

### Frame rate per view

`--mode views` runs the app's own benchmark (`window.runBenchmark()`, [below](#run-benchmark)) over the
overview and every registered bench, at the fixed `high` tier on WebGPU, with `--views-seconds` (3) of
samples each: **FPS** (frames over wall time), median / p95 / p99 / max ms and frames over 50 ms.

With `--real-gpu` (1920×1080) two things are gated:

- the overview holds **45 FPS**;
- every bench holds the **floor stated for that adapter** in `config/perf-baseline.json` →
  `floors.<adapter>`, keyed by vendor and architecture (`intel xe-lpg`). A floor is 80 % of what was
  measured, rounded down, never above 60. `floorSources.<adapter>` keeps the build, date and render
  resolution it came from; a run at another resolution says so.

On a software rasteriser the numbers are printed and nothing is gated. Two ways to state floors, both
on a named real GPU at 1920×1080:

```bash
npm run test:perf -- --write-floors seg-benchmark-….json    # the file from the button; no browser needed
npm run test:perf -- --url <preview URL> --project webgpu --real-gpu --mode views --write-floors
```

Commit the floors and paste the table into the State of the App comment.

### Run benchmark

**Graphics settings → Run benchmark** (both renderers), or `window.runBenchmark({ views, tiers, seconds,
settleSeconds })`. It is a lazy chunk, `src/benchmark/`. It visits the overview and each bench in focus at
`low`, `high` and `ultra`; the quick choice is the overview and the current bench. WebGL2 has no tiers and
measures its one quality.

- **Same work everywhere.** Each view starts from boot plants, seed 1, the bench's own camera and an SEG
  spinning up, and every drawn frame advances the session clock by 1/60 s. Only frame times are wall time.
  A slower machine therefore covers less simulated time in the same seconds.
- **Per view:** median, p95 and p99 frame time (the table's "1% low"), render resolution, CPU ms and, with
  `timestamp-query` (`?gpuTiming=1`; the result offers the reload), GPU ms and the profiler's per-pass split.
- **Recommended tier:** the highest one where every view is within 10 % of 60 FPS (or of the display's own
  interval when that is longer) and the GPU, if timed, fills at most 80 % of it. **Use this tier** saves it.
- **The JSON** holds the adapter's vendor and architecture and nothing else about the machine, the build SHA,
  canvas size, settings and results. It is downloaded, never sent anywhere.
- The lab is put back afterwards, also after **Cancel**. It does not start while a hardware twin, experiment,
  circuit, replay or recording is active, and stops if the tab is hidden.

`npm run test:benchmark` covers the statistics and the format, `e2e/benchmark.spec.js` a two-view run.

### Memory and the soak

`--mode memory` takes **5 cycles** (`--cycles`) through every bench and back to the overview. After
each cycle it forces garbage collection (CDP `HeapProfiler.collectGarbage` ×3 + `gc()`), then reads
the JS heap, DOM node and listener counts, and the **live GPU objects**. The probes (an init script,
`pagePerfProbes` in `scripts/lib/perf-lib.mjs`) wrap `createBuffer` / `createTexture` (WebGPU) and
`create*` / `delete*` of buffers, textures, framebuffers, renderbuffers, vertex arrays and programs
(WebGL2). "Live" means created and neither destroyed nor garbage-collected — an object dropped
without `destroy()` is not a leak, one that is kept is.

| Limit | Value |
|-------|-------|
| heap after GC, cycle 5 vs cycle 2 | grows < 10 % |
| live GPU buffers and textures, cycle 5 vs cycle 2 | the same number |

**The rewind buffer is shortened to 5 s for these cycles.** The timeline keeps 300 s of history
([`TIMELINE.md`](./TIMELINE.md)), so on a normal boot the heap grows for the first five minutes by
design, which is longer than the cycles take. `capRewind` in `scripts/perf.mjs` sets
`labTimeline.history.maxSeconds`, so the buffer is full before cycle 1 ends. It still records and evicts,
so history it fails to drop still counts as growth, and the check fails if the cap did not take. The
soak runs with the full buffer: its 20 % warm-up covers the filling only from about 25 minutes up.

Measured 2026-12-29 (`webgl2` headless, plant running, 14 minutes): the full buffer took the heap from
7 to 20 MB in 300 s, then 19.5–20.9 MB until the end, at about 8 000 frames held. A 60 Hz display holds
18 000, so expect more there. With the 5 s cap the heap went from 8.7 MB at 2 minutes to 9.3 MB at 14.

Cycle 1 is allowed to be larger: lazy chunks, pipelines and caches fill once. On a heap this small the
engine's own tier-up can also add more than 10 % between cycles 2 and 5 (see the WebGPU row under
[Measured](#measured-with-this-change)); `--cycles 12` shows whether the tail is flat. `--mode soak` runs the
plant (`#startBtn`) for `--soak-minutes` (30), moving the camera across the benches, with one forced
GC and a heap sample every `--soak-sample-seconds` (60): **no console / page / GPU error and no
error-boundary entry, and a flat heap** — after the first 20 % (warm-up), the last quarter's mean is
within 10 % of the first quarter's.

## Auto-quality

`src/auto-quality.ts` (pure, `npm run test:auto-quality`) decides what to give up when frames are late;
`PerformanceProfiler` feeds it and the render loop applies it. WebGPU only.

A slow `requestAnimationFrame` is not proof of a slow GPU: Energy Saver, iOS Low Power Mode, remote
desktops and 30 Hz projectors hold an idle GPU at a steady 33 ms. Frames count as late above 4/3 of the
budget, which is 16.7 ms, or the display's own interval once it is known to be longer. A panel faster than
60 Hz does not raise the bar. Two late windows (0.75 s each) in a row, then:

| | Load is real when | Otherwise |
|---|---|---|
| GPU timing on (`?gpuTiming=1` + debug-panel toggle) | GPU time > 80 % of the budget | the interval is the display's; nothing changes |
| no timing | a **probe** is faster: about a second at 0.6 resolution and 35 % particles, tier held | everything is restored and the interval becomes the budget |

- **Order.** Resolution 1 → 0.85 → 0.7 → 0.6, then the tier `high` → `medium` → `low` → `critical`. Up is
  the reverse. A hand-set `renderScale` turns the resolution steps off.
- **Restraint.** 350 ms after each change is not measured, nor are the first 1.5 s or frames while a pipeline
  tier compiles. A step up needs four windows on time; each one that does not hold doubles that wait (to
  128). Resizes happen at the top of a frame, before anything is encoded.
- **Limits.** Below 24 fps, or once load was proven on this bench, a second probe also drops the tier, since
  few displays are capped that low. A bench held at 24–45 fps by work that neither pixels nor particles
  affect (a solver, the main thread) is therefore taken for capped and keeps its quality; GPU timing or the
  `low` preset settles it.
- **Fixed presets.** `quality=low|high|ultra` never adapt. `ultra` is `high` with a 4096² shadow map (64 MiB,
  not 16) and 1.5× particle caps. The **Graphics settings** panel (Rendering section, or
  `window.openGraphicsSettings()`) sets these fields and remembers them.

`getRendererInfo().quality` and the debug panel show the tier, resolution, display interval and reason.

## Bundle budgets

`config/bundle-budget.json` keeps a gzip budget for each chunk a first visit downloads. #281 asks
for **≥ 5 % headroom on each, with no budget raised**: `check-bundle-budget` prints a note when a
chunk is above 95 %. Moves that bought it, none of which changes what a visitor can do:

| Move | Moved out of | Costs |
|------|--------------|-------|
| `initLabConfig` (the share-link loader) split from the config reader: one `lab-config` chunk, not six copies | entry + share chunks | nothing |
| The performance panel (`debug-panel*`, ~20 kB) is built on first **Ctrl+Shift+D** / `window.openDebugPanel()` | WebGPU chunk | one small fetch on first open |
| Hardware links (Web Serial, Bluetooth, WebUSB, mock board) load when someone connects | entry | the first connect fetches one chunk; a failed fetch is a failed connect, reported like any other |
| Lab sonification (`src/audio/`, ~30 kB of source) loads only under `?audio=1` | entry | nothing without the flag |
| Each bench's drawing (`devices/**/*-draw.ts`: mesh, effects, CPU particle path) loads on its first draw ([Add a bench](./AGENTS.md#add-a-bench)). The overview fetches the benches in view; a `?mode=` / `#lab2=` link fetches only its own | entry + WebGL2 chunk | one 1–5 kB fetch per bench on show; a plain pad for the frame or two until it lands |
| The WebGL2 wave heatmap (`fdtd-heatmap-overlay.ts`) loads on the first pulse-coil focus, not at boot | WebGL2 boot | one 3 kB fetch on that focus |
| The KTX2 parser and upload (`ktx2-gpu.ts`, `ktx-parse`) load with the first GLB that carries textures; only the format choice stays | entry | nothing without a textured GLB |
| The home ↔ scooter link (`src/mobility/`: bus, controls, Sankey panel, its CSS) loads when it is switched on | never in the entry | one fetch when first switched on; nothing without it |
| `//` comments inside the WebGL2 GLSL strings are dropped by the production build (`scripts/vite-plugin-glsl-strip.mjs`; line numbers stay) | WebGL2 chunk | nothing |

`check:entry-chunk` fails if any of these leaks back (`src/audio/`, `src/debug-panel*`, the four
transports, the bench drawings, the KTX2 parser; the debug panel and the bench drawings are also
forbidden in the WebGPU chunk).

**A trap worth knowing.** The repo compiles with `verbatimModuleSyntax`, so
`import { type Foo } from './x'` is **not** erased — it stays as a side-effect `import './x'`, and
keeps `./x` in the chunk graph. Write `import type { Foo } from './x'`.
`multi-device-visualizer.ts` had five of those; they were hiding how the chunks really split.

**Read the entry number with its closure.** Rolldown folds a chunk that only the entry and the
WebGPU chunk share into the entry when nothing stops it, so moving code out of one file can show up
as bytes in the other. The line `entry closure: N chunks, X kB (Y kB gzip)` printed by
`npm run check:bundle-budget` is what a visitor downloads before `main.ts` runs, and it is the
number that fell.

| | Before (`main` at the start of #281) | After |
|--|--------------------------------------|-------|
| entry chunk, gzip | 131.0 kB (86 % of 152) | 144.0 kB (95 % of 152) |
| WebGPU chunk, gzip | 131.6 kB (97 % of 135) | 123.9 kB (92 % of 135) |
| WebGL2 chunk, gzip | 20.0 kB (95 % of 21) | 19.5 kB (93 % of 21) |
| entry closure | 24 chunks, 587.0 kB, 194.1 kB gzip | 23 chunks, 570.1 kB, 187.3 kB gzip |

The entry file grew then because the WebGPU chunk's shared code moved into it; the visitor's total
went down. Two more benches later (home solar, e-scooter) it was at 150.2 kB. With the bench
drawings and the KTX2 parser out (2026-12-26):

| | Before | After |
|--|--------|-------|
| entry chunk, gzip | 150.2 kB (99 % of 152) | 142.0 kB (93 % of 152) |
| WebGPU chunk, gzip | 132.5 kB (98 % of 135) | 132.2 kB (98 % of 135) |
| WebGL2 chunk, gzip | 19.7 kB (94 % of 21) | 17.0 kB (81 % of 21) |
| entry closure | 24 chunks, 195.1 kB gzip | 23 chunks, 186.3 kB gzip |

A new JS-only bench now adds its plant and its description to the entry, not its drawing. The WebGPU
chunk is the one nearest its budget. If the next change pushes one over, move something else out (the candidates still in the entry: the hardware bridge itself, the SEG tour and
glossary, the replay player) rather than raising the number.

## Service worker

The contract, implemented in `src/classroom/sw-template.js` and
`scripts/vite-plugin-precache.mjs`, proven by `scripts/tests/classroom.test.mjs` (the worker run in
a sandbox with a fake network) and `e2e/edge-cases.preview.js`. Details: `docs/CLASSROOM.md`.

- **Core shell, atomic.** `index.html` plus the entry chunk's static imports (from Vite's
  manifest) install all-or-nothing, three tries per file; a failure deletes the half-built cache and
  fails the install, so the worker never activates without a shell.
- **Optional assets cannot fail the install.** Everything else (lazy chunks, workers, WASM, GLBs)
  is fetched best-effort after the core, one try each. A miss that later succeeds on the network is
  cached on the way through; a 503 is never cached.
- **No double downloads.** Hashed files are fetched with the default cache mode (the page just
  loaded them: a cache hit); files that keep their name use `no-cache` (a revalidation), never
  `reload`. `test:perf` records the first visit with the worker and fails on any URL fetched in
  full twice.
- **An open tab survives a redeploy.** The new worker waits and only skips waiting on the page's
  *Reload*; until then the tab keeps loading from the cache it was built with, including chunks the
  new deploy deleted. A tab with no worker gets the banner below.

## Error boundary

An inline classic script at the top of `index.html` (it must run when the module graph does not).
It listens, in the capture phase, for `error`, `unhandledrejection` and `vite:preloadError`, and
shows **a message with Reload** — never a silent blank canvas. It never calls `preventDefault`, so
the console keeps the original error.

| Situation | What the user sees |
|-----------|--------------------|
| A lazy chunk fails to load | a banner, "Part of the lab could not be loaded", the app keeps running |
| …and a newer build is live (`version.json` ≠ `<meta name="build-sha">`) | "The lab was updated … Reload to get it." |
| …and the browser reports offline | "You appear to be offline … reconnect, then reload." |
| The entry module fails, or an error is recorded and no renderer has come up after 8 s | a full-screen card, "The lab did not start", with the details to paste in a bug report |
| Any other uncaught error / rejection while running | a banner, "Something went wrong" (deduplicated, at most six at a time) |
| The renderer's own cards (WebGPU hard-fail, device lost, WebGL2 context lost) | those cards; the boundary stays out of their way |

Ignored on purpose: the `ResizeObserver loop` notice, browser-extension scripts, a cross-origin
"Script error." with no file, an `AbortError`. App code reports what it has handled but the user
should still know about with `reportAppError(where, err, { fatal })` (`src/app-error.ts`); the
window object `window.segErrorBoundary` (`report`, `entries`, `fatal`, `dismiss`) is for tests.
`scripts/tests/error-boundary.test.mjs` runs the inline script in `node:vm` with a fake DOM.

The floating-promise cleanup that goes with it: the boot, share-link, hardware, explainer and
device-lost paths no longer suppress `no-floating-promises`; every one ends in a `.catch` that
reports or a `try`/`await`. (`eslint-suppressions.json` keeps 12 findings elsewhere — debug panel
DOM, telemetry export, operator bench API — outside this issue's paths.)

## Edge cases

Every case ends in a working app or a visible, actionable message, and every one has a test.
`npm run test:edge-cases` is the browser-free half; `npm run test:e2e:offline` runs
`e2e/edge-cases.preview.js` against a production build (CI: `validate.yml` e2e job).

| Case | Outcome | Test |
|------|---------|------|
| `sim_core.wasm` fetch fails | the benches run on the JavaScript plant; a notice says the C++ plant and Circuit Lab are off, Reload retries | e2e: *WASM fetch fails* |
| A lazy chunk answers 404 | banner with Reload; the app keeps running; Reload recovers | e2e: *a lazy chunk answers 404* |
| The entry chunk answers 404 | full-screen card, never a blank page | e2e: *the entry chunk answers 404* |
| Network drops mid-session | the next lazy chunk says "offline"; the open bench keeps running | e2e: *the network drops mid-session* |
| Offline **first** visit | the browser's own offline page: nothing of the lab has been fetched, so no worker exists to answer. After one online visit the lab boots offline | `e2e/offline.preview.js` |
| Redeploy under an open tab, no worker | "The lab was updated … Reload" | e2e: *a redeploy under an open tab with no worker* |
| Redeploy under an open tab, with worker | the tab keeps working from its cache; Reload moves to the new build | e2e: *a failed optional asset … an open tab survives a redeploy*; `classroom.test.mjs` |
| An optional asset 503s at install | install succeeds; that asset is cached when first used | same; `classroom.test.mjs` §3b |
| `localStorage` blocked or full | defaults; Lab-mode and renderer choices last the session; no throw | `edge-cases.test.mjs` §3; e2e: *localStorage blocked / full* |
| Tab backgrounded 10 minutes | the first frame back steps the plant ≤ 0.25 s (`clampFrameDelta`), it does not jump; non-finite gaps skip the frame | `edge-cases.test.mjs` §1; e2e: *a tab backgrounded for 10 minutes* |
| Rapid bench switching | three passes over every view without waiting land on the last, no errors | e2e: *rapid bench switching* |
| Resize and rotation bursts | one canvas rebuild at a time, the last size wins, a failed rebuild is reported and does not wedge the next | `edge-cases.test.mjs` §4; e2e: *resize and rotation bursts* |
| WebGL2 context lost | a card with Reload; Reload rebuilds the scene | e2e: *the WebGL2 context is lost mid-run* |
| WebGPU device lost | the device-lost card with Reload | `e2e/gpu.webgpu.js` (`simulateDeviceLost()`) |
| Numeric URL flag out of range (`?renderScale=-1e9`, `NaN`, `1e999`, …) | clamped to the field's range, or the default when the value is unusable; never a throw, always finite | `edge-cases.test.mjs` §2 (every numeric field × 18 hostile values) |

## Measured with this change

One machine (CPU hash `c06e630af4`, a cloud container), Chromium 158, a production build behind
`vite preview` (`local` profile), `webgl2` = headless, `webgpu` = headed on SwiftShader. **Before** =
`main` as #281 started, **after** = this change. Times are medians of 3–5 loads after a discarded
warm-up and move by ±15 % between runs; transfer does not move at all.

| | webgl2 before | webgl2 after | webgpu (SwiftShader) before | webgpu after |
|--|--:|--:|--:|--:|
| cold transfer, gzip-equiv. kB | 356.7 | 352.0 | 478.6 | 466.8 |
| cold first frame, ms | 932 | 913–1020 | 1518 | 1493–1764 |
| warm transfer, kB | 6.4 | 6.2 | 6.4 | 6.2 |
| warm + service worker transfer, kB | 11.0 | 9.9 | 11.0 | 9.9 |
| **first visit with the worker, settled, kB** | **1430.2** | **1063.2** | **1552.5** | **1063.5** |
| URLs fetched in full twice on that first visit | 35 | **0** | 35 | **0** |

The first-frame times are within noise of each other: this change does not claim a faster boot, it
claims fewer bytes on the path and none wasted. The last two rows are the service worker: the old
install re-fetched the whole precache with `cache: 'reload'` while the page was loading the same
files; it now shares the HTTP cache with the page.

**Memory, 5 cycles through 17 views, forced GC between** (`--mode memory`):

| | heap after GC, cycle 1 → 5 | cycle 2 → 5 | live GPU objects, cycle 2 → 5 |
|--|--|--|--|
| webgl2 | 6.0 → 6.2 MB | +2.9 % | buffers 23 → 23, VAOs 13 → 13, programs 8 → 8, textures 0 → 0 |
| webgpu (SwiftShader) | 7.0 → 8.5 MB | **+16.6 % — over the 10 % limit** | buffers 332 → 332, textures 8 → 8 |

**The WebGPU row fails the strict rule, and it is not a leak.** What was measured, so the owner can
tell the same thing on a real GPU from a different one:

- `--cycles 12` on the same build: heap after GC 7.0, 7.3, 7.5, 8.3, 8.9 MB (cycles 1–5), then
  8.2, 8.3, 8.4, 8.3, 8.3, 8.5, 8.5 (cycles 6–12) — flat from the sixth cycle on, with DOM nodes
  back at 2733 and listeners at 224–226. The 10 % rule on a 7 MB base is 0.7 MB, and the
  warm-up is about 1.2 MB.
- A heap-snapshot diff between cycle 2 and cycle 5 (+0.83 MB) is almost entirely the engine's own
  tier-up — machine code (+416 kB), bytecode and metadata (+123 kB), feedback vectors, the
  `Code` objects — and the browser's performance-timeline entries (layout-shift, long-animation-
  frame and DOM-rect records). No application constructor is among the top growers.
- Live GPU buffers (303 in cycle 1, 332 in every cycle after it) and textures (8) are identical
  from cycle 2 on — nothing is created per visit.

The gate in CI is `--project webgl2` (`validate.yml` → `perf`), which passes. The WebGPU rule is
**an owner action**: `test:perf --project webgpu --real-gpu --mode memory --cycles 12` on the named
GPU. If a real GPU also shows a flat tail with a few-hundred-kB warm-up on a heap this small, the
honest fix is to compare cycle 2 with a *later* cycle, not to raise the limit — decide that
with the numbers in hand, not here.

**30-minute soak** (`--mode soak --soak-minutes 30`, `webgl2` headless, plant running, camera moved
across the benches, forced GC every minute): **no console, page, GPU or error-boundary event; the
heap after GC went 4.6 MB at the start → 6.9 MB by minute 4 and then stayed between 6.5 and
7.8 MB until minute 30 (last quarter vs the first post-warm-up quarter: +3.1 %)**; 843 RPM at the
end. One machine, a software rasteriser — a real GPU's soak is still the owner's.

## What this cannot show from here

Owner actions, in the order the release gate (`docs/RELEASE.md`) wants them:

1. **A named real GPU at 1920×1080**: overview ≥ 45 FPS and a stated floor per bench — run the
   [benchmark](#run-benchmark) with `?gpuTiming=1` on one integrated and one discrete GPU, then
   `test:perf -- --write-floors <file>` for each. The import prints the three costliest passes per tier;
   list them here, and change an auto-quality threshold or default only with those numbers in the PR.
2. **The 30-minute soak on that GPU** (`--mode soak`), and the 12-cycle memory run
   (`--mode memory --cycles 12`). The 30-minute soak on the headless WebGL2 path is in
   the Measured section above; it describes one machine and a software rasteriser.
3. **The deployed preview**: `version.json` SHA equal to the commit, `test:smoke` and `test:perf`
   against the preview URL, live screenshots (overview, a focused bench, the debug panel with FPS
   via `?gpuTiming=1`, each error-boundary state), and the State of the App comment with the GO /
   NO-GO verdict.
4. **Seed the `deployed` profile's baseline** with one run against the preview URL, as described under
   [Load](#load).
