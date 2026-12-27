# Scripted experiments

An experiment is a small JSON script — set knobs, ramp them, record catalog
telemetry, judge the result — that runs **live** on the lab you are looking at
or **offline** (headless, faster than real time, in a worker or in Node), and
as a **sweep** over a grid of knob values (epic #224 §3). Every run becomes a
`RecordedRun` in the [analysis panel](./ANALYSIS.md).

**Simulated, not metrology.** A passing `expect` says the simulated plant
behaves the way its equations say; it says nothing about a real bench.

| Piece | Module |
|-------|--------|
| Format (types) | `src/experiments/types.ts` |
| Validation | `src/experiments/validate.ts` |
| Knobs | `src/experiments/knobs.ts` |
| Record keys | `src/experiments/readers.ts` |
| Interpreter (one timeline, two clocks) | `src/experiments/interpreter.ts` |
| Verdicts (`expect`) | `src/experiments/expect.ts` (fits from `src/analysis/fit.ts`) |
| Headless bench | `src/experiments/bench.ts` |
| Offline runner + sweep summary | `src/experiments/offline.ts` |
| Worker | `src/workers/experiment-worker.ts` |
| Live runner | `src/experiments/live-runner.ts` (hooks `LabSession.experimentClock`) |
| Public API / sweep pool | `src/experiments/run.ts` |
| Reference experiments | `src/experiments/reference/*.experiment.json` |
| Panel | `src/experiments/experiment-panel.ts` |
| CI | `scripts/tests/experiments.test.mjs` (`npm run test:experiments`, offline) · `scripts/tests/experiments-live.test.mjs` (`npm run test:experiments:live`, the live runner on a headless `LabSession`) |

All of it is lazy: the entry chunk carries only the `window.lab` hooks, the
**Experiments** button and the `LabSession.experimentClock` slot
(`npm run check:entry-chunk` fails the build if any `src/experiments/` module
reaches the entry closure).

## Running one

```js
await window.lab.listExperiments();                 // shipped experiments
await window.lab.runExperiment('lorentz-force-vs-field');            // offline (default)
await window.lab.runExperiment('lorentz-force-vs-field', { runner: 'live' });
await window.lab.runExperiment({ id: 'mine', title: '…', config: { mode: 'hall' }, steps: [/* … */] });
window.lab.openExperiment('transformer-turns-ratio');                // the panel
```

`runExperiment(idOrDef, opts)` resolves with the `RecordedRun` (for a sweep,
the summary table) and adds every run to the analysis store. Options:
`runner` (`'offline'` | `'live'`), `wasm` (C++ focus plant; default the
experiment's `wasmPhysics`, else the page's), `onProgress(0..1)`, `signal`
(`AbortSignal`), `store: false`.

The **Experiments** button (Telemetry Export row) opens the panel: pick an
experiment, **Run offline** / **Run live**, read the verdicts, **Open in
Analysis**. `?experiment=<id>` (or a share link carrying it) opens the panel on
that experiment at boot; a `.lab.json` with an `experiment` object adds it to
the panel.

## Format

```json
{
  "id": "lorentz-force-vs-field",
  "title": "Force on a current-carrying rail vs B",
  "description": "optional prose",
  "config": { "mode": "lorentz-sled", "wasmPhysics": true, "seed": 42 },
  "steps": [
    { "at": 0,  "set":    { "drive": 1, "lorentz-sled.fieldT": 0.05 } },
    { "at": 1,  "ramp":   { "lorentz-sled.fieldT": [0.05, 0.6] }, "over": 10 },
    { "at": 1,  "record": ["lorentzFieldT", "lorentzCurrentA", "lorentzForceN"], "hz": 30, "until": 11 },
    { "at": 11, "expect": { "fit": { "x": "lorentzFieldT", "y": "lorentzForceN", "model": "linear", "r2": { "gt": 0.98 } } } }
  ],
  "plots": [{ "x": "lorentzFieldT", "y": "lorentzForceN", "fit": "linear" }]
}
```

| Field | Meaning |
|-------|---------|
| `id` | `^[a-z0-9][a-z0-9-]{0,63}$`; a shipped file is `<id>.experiment.json` |
| `config` | [LabConfig](./LAB_CONFIG.md) fields, through the same coercion as the URL — an unknown or unparsable field is an **error**. `mode` (a catalog device) is required: it is the focus plant. `fieldCoupling` / `chargeCoupling` also step the coupling sources into the focus. `circuit` (an example id or a netlist, [CIRCUIT.md](./CIRCUIT.md)) wires a Circuit Lab circuit for the run: its keys are checked against the netlist, and the run needs `sim_core.wasm` on either backend |
| `dt` | Offline step, s (default 1/60, the live substep at 1×; 1e-5 … 0.1). Live runs use the frame loop's substeps (cut at the next event, see below) |
| `duration` | Run length, s (default: the last step's end; cap 600) |
| `steps` | Each has `at` (s on the run clock) and exactly one of `set`, `ramp`, `record`, `expect` |
| `plots` | Hints for the analysis panel (`x`, `y`, optional `fit`) |
| `sweep`, `summary`, `summaryExpect` | See [Sweeps](#sweeps) |
| `snapshot` | Start from a saved operating point — a [plant snapshot](./SNAPSHOTS.md) object (`await window.lab.captureSnapshot()`). Offline it loads into the fresh bench (every device it steps, the operator — STARTed if it was idle — and the C++ focus plant, exactly when the snapshot was taken on that mode, else cross-loaded from the device keys); live it restores the lab before the config and steps apply. Without a `seed` in `config` the run takes the snapshot's. A snapshot that does not parse is an error; a C++ plant that refuses the vector (another build) keeps its own state and the run reports a warning |

### Steps

| Step | Shape | Notes |
|------|-------|-------|
| `set` | `{ "at", "set": { knob: value } }` | Written once, before the plant steps from `at`. Booleans take `true`/`false` or 1/0 |
| `ramp` | `{ "at", "ramp": { knob: [from, to] }, "over": s }` | Linear, written every batch from `at` to `at + over`; the end value is written once when the ramp ends. Switches cannot be ramped |
| `record` | `{ "at", "record": [keys], "hz"?: 30, "until"? }` | Samples on the run clock at `hz` (≤ 10 kHz), at most one row per batch (offline: per `dt`); rows carry the clock time they were taken at. Record steps may not overlap |
| `expect` | `{ "at", "expect": {…} \| [{…}, …] }` | Judged when the clock reaches `at`, over the rows recorded up to then (`from` / `until` narrow the window) |

Steps run in time order; at the same `at`, in file order.

### Knobs

| Knob | Writes | Range |
|------|--------|-------|
| `drive` | operator throttle (`segOperator.targetDrive`), the drive slider | 0 … 1 |
| `<deviceId>.<setpointId>` | every catalog setpoint (`physics/devices.json` `setpoints`): `pulse-coil.pulseCoilCharge`, `halbach-viz.halbachSegments`, `lorentz-sled.lorentzField`, `drop-tube.dropTubeSigma` | the setpoint's min … max (clamped, with a validation warning) |
| `transformer.leakage` | the transformer's leakage toggle (k = 0.97 → 0.72) | 0 / 1 |
| `hall.carrierMetal` | the Hall strip's carrier profile (semiconductor → metal) | 0 / 1 |
| `circuit.elem.<id>.<param>` | a wired circuit's element value (`circuit.elem.C1.c`, `circuit.elem.R1.r`), a live `setParam`, so the circuit runs on ([CIRCUIT.md](./CIRCUIT.md)) | the parameter's range (`c` > 0, `k` < 1, …) |
| `<bench>.field.probe.x\|y\|z` | the field probe position, device-local scene units, on every bench with a catalog `fieldSources` row (ADR-0017); no state field is written — the probe lives beside the plant, so snapshots are unchanged | the row's `bounds` |

Aliases: `lorentz-sled.fieldT`, `halbach-viz.segments`, `pulse-coil.chargeV`,
`drop-tube.sigma`. A knob writes the same `physicsState` field through the same
helper as the operator control it stands for (live, through the control's
`window` API, so the slider follows); the C++ plant picks it up through
`syncWasmFocusKnobs` on the next substep. A knob must live on a device the run
steps.

### Record keys

Any catalog telemetry key (`physics/devices.json` `telemetryKeys`, listed with
units in [`TELEMETRY.md`](./TELEMETRY.md)) of a device the run steps — the
device's `physicsState` field, exactly what TelemetryHub publishes — plus the
SEG operator keys (`rpm`, `omega`, `corona`, `voltage`, `current`, `power`,
`fieldSim`, `energyDensity`) and any knob id (so a ramp's own setpoint can be
an axis). `t` is always the first column.

Field-volume keys (ADR-0017), on every bench with a `fieldSources` row:
`<bench>.field.probe.Bx|By|Bz|B` (tesla at the probe point — the exact kernel
sum over the catalog sources, computed from the plant state, so it works
headless and on both renderers) and `<bench>.field.drive.<group>` (a source
group's drive as the field model saw it — e.g. `pulse-coil.field.drive.coil`,
the coil's **signed** current, where the `pulseCoilCurrentA` telemetry key
peak-holds below 1 A). SEG field keys need the live roller layout and read NaN
headless.

Circuit Lab keys (#256), with a `config.circuit`:

- `circuit.node.<name>.v`: a node voltage, named in the netlist's `n` (or
  `gnd`).
- `circuit.elem.<id>.i|v|p`: element current (first terminal → second),
  voltage, and absorbed power.
- `circuit.port.<id>.p`: the power a bench port puts in, across its
  terminals (its own winding losses are not counted).
- `circuit.residual`: the energy books' residual.

A wired bench's own telemetry keys still read: its port driver writes them.

### `expect`

```json
{ "fit":   { "x": "…", "y": "…", "model": "linear" | "proportional" | "exponential" | "power",
             "r2": {…}, "slope": {…}, "intercept": {…}, "b": {…}, "from"?, "until"? } }
{ "stat":  { "key": "…", "of": "mean", "gt": 0, "from"?, "until"? } }
{ "ratio": { "num": "…", "den": "…", "of": "rms", "between": [0.3, 0.34] } }
```

- `fit`: `linear` is OLS with intercept; `proportional` is y = k·x through the
  origin (R² against the mean of y); `exponential` is y = a·e^(b·x) on ln y, and
  its `r2` is **log-space** (as in the analysis panel); `power` is y = a·xᵇ on
  ln x, ln y (bounds on `a`, `b`, `r2`, the last log-space): a scaling law,
  e.g. ripple ∝ 1/C is `b` ≈ −1. At least one bound.
- `stat`: `of` ∈ `mean min max rms std p2p first last freq`. `freq` is the
  cycle frequency in Hz, from the spacing of each cycle's peak, where the
  cycles are cut at rising crossings of the window mean. Peaks are used
  rather than crossings because a damped ring's mean is not its midline.
  NaN with fewer than two cycles.
- `ratio`: `of(num) / of(den)` — e.g. rms(V_s) / rms(V_p).
- Conditions: `gt`, `gte`, `lt`, `lte`, `between: [lo, hi]`, `approx` with `rel`
  (relative, default 1 %) and/or `tol` (absolute). NaN never passes.
- `label` overrides the generated verdict line.

## Two clocks, one interpreter

The interpreter owns no clock. A runner calls `applyDue(t)` before the plant
steps from run-time `t` and `observe(t)` after it reached `t`.

**Offline** steps a fresh `ExperimentBench` every `dt`: its own SEG operator,
its own devices, its own buses and — for a `wasmMode` focus with WASM on — its
own `sim_core` simulator. Each substep runs what a focused live frame runs, in
the same order: coupling sources (physics only) → charge then field bus → SEG
operator → focus plant (C++ with the knob sync and the shared
`applyModePlantToDevices` write-back, or the JS fallback). Devices without a
`wasmMode` (pulse-coil, halbach-viz, drop-tube) always step their TS plant.
The run starts from the plant's created state, with the operator STARTed.
With a `config.circuit` the bench also steps a `CircuitHost` on each substep,
before the plants, as `LabSession` does. Live, the circuit loads into the
session after the start state is restored, without opening the wiring view.

**Live** hooks `LabSession.experimentClock`: `beforeStep(simSteps)` runs at the
top of `stepPlant` (before the buses and the C++ knob sync), `afterPublish()`
at the end of `publishFrame`. Run time is the sum of the substeps actually
stepped, so **pause** stops the experiment, **`.`** advances it a frame and
**slow-mo** stretches it — nothing reads a wall clock or a timer. Like
offline, the first `beforeStep` takes the start's samples (`observe(0)`)
before anything steps. `beforeStep` may cut the frame's batch: it never steps past the timeline's next
event (a set, a ramp's start or end, a record tick, an expect — the
interpreter's `nextEvent(t)`) and never more than 0.1 s, re-split into equal
substeps of at most 1/60 s. So steps and samples land on their own times even
at 1 fps or 3×; a slow frame slows the run down instead of skipping through it
(an uncut batch keeps the frame's substeps). Every plant steps that batch: the
operator and the C++ focus plant inside `stepPlant`, and each JS device plant
in the backend over `LabSession.plantBatch` (`stepDevicePhysicsBatch` — the
session's substeps and operator drive, never the frame's wall-clock time), so
a cut batch is exactly what the JS plants integrate too. With the plant worker
on, devices hold the previous batch's result, so a sample lags its `t` by one
batch.

**A live run starts where an offline run does.** Before its config and steps
apply, it restores a start state: the experiment's `snapshot`, or else a fresh
bench of the devices it steps (`ExperimentBench(...).capture()` — the focus and
any coupling sources, at their created state; the C++ focus plant is
cross-loaded from those keys). The bench's config — `fieldCoupling`,
`chargeCoupling`, and `halbachLinear` / `heronLayout` when the run steps that
bench — takes the experiment's value or the default (`benchConfigDefaults`), so
a coupling a previous run or the teacher left on cannot leak in. `homeMobility`
is not available to an experiment (an error): a run steps one focus bench on its
own clock. A run that steps `home-solar` or `e-scooter` switches it off. The rest of
the lab is left as it stands: other benches, the camera, the look, and the SEG
operator (reset only when SEG is the focus; other runs only borrow its drive
knob). One limit: the C++ SEG roller plant (`@_rollers[]`) has no device keys
to reset it from, so a SEG-focus live run on `?wasmPhysics=1` keeps the live
roller state unless the experiment carries a `snapshot` (no reference
experiment focuses SEG). The same file therefore judges the same claim on the same plant live and
offline — `test:experiments:live` holds them within 2 % (bit-identical at
60 fps for most references).

Operator actions win (ADR-0009): START / STOP / E-stop / reset / replay bump
`segOperator.epoch`, and a changed epoch, leaving the experiment's mode, or a
replay stops the run; the promise rejects with an `ExperimentStoppedError`
whose `run` holds what was recorded (the panel still adds it to Analysis).
Boot-only config (`wasmPhysics`, `plantWorker`, …) cannot change mid-session:
a live run reports it as a warning and its `backend` says what actually
stepped. Live config fields apply like a share link (couplings and seed
included).

`backend` on a run: `wasm` (C++ focus plant), `mixed` (C++ focus + JS coupling
sources), `js`.

## Sweeps

```json
"sweep": { "transformer.leakage": { "values": [0, 1] } },
"summary": { "from": 2, "until": 3, "of": "mean",
             "columns": { "vsOverVpRms": { "ratio": ["transformerVs", "transformerVp"], "of": "rms" } } },
"summaryExpect": [ { "stat": { "key": "vsOverVpRms", "of": "max", "approx": 0.3333, "rel": 0.1 } } ]
```

- Axes are `{ from, to, n }` or `{ values: [...] }`; several axes form a
  cartesian product (first axis slowest), capped at 64 runs.
- Offline, each point is one run, one worker each, at most
  `hardwareConcurrency − 1` (≤ 8) in flight. The point's values are written at
  t = 0 after the t = 0 `set` steps, so they win over them.
- Each run collapses to one summary row: the sweep values, every recorded key
  reduced (`summary.of`, default `mean`) over the window (`summary.from` /
  `until`, default the run's last second), the derived `columns`, and `pass`
  (1 when every per-run `expect` passed). `summaryExpect` is judged on that
  table; the summary is itself a `RecordedRun` (no `t` column, `hz` 0).
- **Live** (`runner: 'live'`, or **Run live** in the panel), the points run
  one after another on the lab you are looking at, each from the same start
  state (above), so point k never inherits point k − 1's plant. A long record
  window at a high rate (the transformer's 2400 Hz) costs one frame per sample
  live — about 40 s per point at 60 fps — which is why the panel defaults to
  offline. The summary's `runner` is `live`.

## Tours

A tour step may `run` an experiment while it shows:

```json
{ "id": "force", "view": "lorentz-sled", "run": "lorentz-force-vs-field", … }
{ "id": "probe", "view": "hall", "run": { "steps": [ … ], "config": { "fieldCoupling": true } } }
```

A string names a shipped experiment; an object is a snippet whose `mode`
defaults to the step's `view` and `id` to `tour-<tour>-<step>`. The run is
live; the tour holds the step until it finishes, prints the verdicts, then
counts the step's `durationSec` from there. Leaving the step stops the run.
`test:experiments` checks every tour `run`.

## Reference experiments

Each runs in CI on **both** backends; the measured numbers of every verdict
must agree between the C++ plant and the JS fallback within 2e-3 relative. A
circuit experiment runs the C++ circuit solver under either flag, because the
circuit owns its bench. Its numbers agree exactly, and the run's `backend`
says `wasm`.

Each also runs **live** in CI (`npm run test:experiments:live`): a headless
`LabSession` with every device plant, the real window API, and a frame loop in
WebGL2's order (`stepPlant` → `stepJsDevicePlant` → `publishFrame`), on the JS
plants and on the in-loop C++ plant, at 60 fps and at 20 fps (every batch cut
at its next record tick). Every verdict must pass live, and every measured
number must agree with the offline run of the same file within 2 % — a plant
that stepped anything but the session's batch drifts well past that.

| Experiment | Claim | Measured (both backends) |
|------------|-------|--------------------------|
| `lorentz-force-vs-field` | Ramping B 0.05 → 0.6 T at full supply, F = I·ℓ·B rises near-linearly with B (back-EMF B·ℓ·v trims I as the sled speeds up) | R² 0.998, slope 4.53 N/T, F_max 2.72 N |
| `homopolar-emf-vs-rpm` | EMF = ½·B·ω·r²: proportional to RPM with slope ½·B·r²·2π/60 = 5.645e-4 V/RPM (B 0.55 T, r 0.14 m). The 8 mΩ loop brakes the disc to ≈ 54 RPM at full drive | R² 0.99999, slope 5.636e-4 V/RPM (−0.15 %) |
| `transformer-turns-ratio` | Sweep over the leakage toggle: tightly coupled, rms(V_s)/rms(V_p) sits just under N_s/N_p = 1/3; leakage (k 0.72) drops it sharply. 1/2400 s step and 2400 Hz sampling so the 60 Hz waveform is resolved (at 1/60 s every sample lands on the same phase) | 0.304 (k 0.97), 0.135 (k 0.72) |
| `pulse-coil-field-vs-current` | The probe at the centre of the 48-turn coil reads B_y = μ0·N·I/√(L² + 4a²) through a discharge: linear in the coil's signed current, slope 3.380e-4 T/A (L 154 mm, a 45 mm). Checks the field model against its textbook formula, not the bench against a gaussmeter. No C++ plant for this bench — JS on both runs | R² 1.000, slope 3.3796e-4 T/A (formula 3.3796e-4), \|B\|max 3.09 mT |
| `rectifier-ripple-vs-c` | Circuit Lab: the transformer's secondary → four-diode bridge → C ∥ 100 Ω. A sweep of C over 0.47 … 4.7 mF gives ripple p-p ∝ Cᵇ with b ≈ −1 (between charging pulses the capacitor alone feeds the load). Energy residual < 1 % per run. C++ solver on both backends | b −1.022, R² 0.99997, ripple 0.765 → 0.073 V |
| `pulse-coil-rlc-resonance` | Circuit Lab: a capacitor at 24 V switched across the pulse coil's R and L. A sweep of C gives ring f ∝ Cᵇ with b ≈ −½, and the 0.47 mF ring sits at ½π·√(1/LC − (R/2L)²) = 211.6 Hz. Residual < 1 % once ringing (from 60 ms) | b −0.506, R² 0.99998, f 211.5 Hz (0.04 %) |
| `heron-torricelli` | Torricelli says water under a head H can rise H. A slow drive ramp sweeps the head 0.1 → 3.6 m; the jet's ideal height v²/2g is proportional to it with slope C_d²/(1 + friction) — this nozzle (C_d 0.35) leaves the jet 12 % of the head, and pipe friction takes about 2 % of that. `heronJetHeightM`, the simulated jet read back from the liquid solver, is recorded for a WebGPU run to plot against it; it reads 0 here (no solver in a headless plant), so no verdict uses it | R² 1.000, slope 0.1202 (C_d² = 0.1225), head span 3.47 m, v up to 2.88 m/s |
| `hall-voltage-vs-field` | With field coupling on, the Halbach array (4 → 24 segments) sets the Hall strip's B; at fixed current V_H = I·B·R_H/t, proportional to B with slope I·R_H/t | R² 1.000, slope 8.988 V/T (0.72 A × 6.24e-3 m³/C / 0.5 mm = 8.99) |

## Adding one

1. Write `src/experiments/reference/<id>.experiment.json`.
2. `npm run test:experiments -- --verbose` prints every verdict's measured
   numbers on both backends. Bounds should follow from the plant's equations
   (say which in `description`), not from whatever the run printed.
3. It shows up in the panel and in `window.lab.listExperiments()` with no
   registration step.
