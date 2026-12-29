# Plant snapshots (#224 §2)

A **plant snapshot** is the lab's simulated state at one instant — every device
plant, the SEG operator, the session clock and seed — as plain JSON. Restore one
and the live loop steps on from it exactly as the original run would have. It
is a save point for this model, **simulated, not metrology**: it records what
the classroom plants were integrating, not anything an instrument measured.

Uses: start an experiment from a steady operating point instead of spinning up
(an experiment's `snapshot` field, [`EXPERIMENTS.md`](./EXPERIMENTS.md), or a
`.lab.json` `state`), A/B two settings from the same point, take a telemetry
replay over and run it live, and E2E tests that skip a spin-up. The offline
experiment bench speaks the same format (`ExperimentBench.capture()` /
`restore()`); `test:experiments` checks that a bench restored from a snapshot
steps on bit-identically with the one it was taken from, on WASM and JS.

## API

```js
const snap = await window.lab.captureSnapshot();     // → PlantSnapshot (below)
const ok = await window.lab.restoreSnapshot(snap);    // → boolean
```

| Call | Signature | Notes |
|------|-----------|-------|
| `window.lab.captureSnapshot` | `() => Promise<PlantSnapshot>` | Lazy chunk (`src/session/lab-snapshot.ts`) — nothing here is in the entry bundle. |
| `window.lab.restoreSnapshot` | `(state: unknown) => Promise<boolean>` | Validates untrusted input (`parsePlantSnapshot`). `false` when it is not a snapshot, or the C++ plant refused its vector; the JS plants, operator and clock are restored either way. |
| `window.lab.loadConfig(file)` | — | A `.lab.json` with a `state` applies its `config` first, then calls `restoreSnapshot(state)` (`src/config/lab-file.ts`). `exportLabFile()` includes `state` from `captureSnapshot()`. |

Pure helpers (`src/session/plant-snapshot.ts`, Node-testable):
`saveDeviceState(id, physicsState) → Record<key, number>`,
`packDeviceState(id, physicsState) → Float64Array` (layout order, NaN = absent),
`loadDeviceState(id, physicsState, values) → keys written`,
`cppStateFromKeys(id, keyed, base?, prefix?) → Float32Array | null` and
`keysFromCppState(id, vector)` (JS ⇄ C++ cross-load), `parsePlantSnapshot(input)`.

## Snapshot JSON

```jsonc
{
  "format": "seg-plant-snapshot",
  "version": 1,
  "plantStateVersion": 3,           // PLANT_STATE_VERSION of the writer; absent in old files = 1
  "layoutHash": 562042932,          // PLANT_STATE_LAYOUT_HASH (0x21801834) of the writer
  "catalogHash": "81caf605beca",    // sha256(physics/devices.json)[:12], informational
  "backend": "js",                  // js | wasm | wasm-worker — who stepped the focus plant
  "focus": "seg",                   // plant focus (overview steps SEG)
  "view": "overview",               // selected view
  "t": 12.5,                        // session clock, s (telemetryHub.getSimTimeS)
  "seed": 4242,                     // getSimulationSeed(), null when unseeded
  "config": { "look": "lab" },      // non-default LabConfig share fields
  "speed": 1,                       // sim-rate multiplier
  "operator": {                     // SEGOperatorState incl. its smoothed outputs
    "status": "operational", "isRunning": true, "targetDrive": 1,
    "magneticFieldStrength": 1, "loadResistance": 100, "totalEnergy": 0,
    "efficiency": 90, "displayRpm": 3000, "displayField": 0.7,
    "physics": { "segOmega": 1, "corona": 1, "energyLevel": 1, "magneticFieldStrength": 1 }
  },
  "devices": {                      // every JS device plant, through its layout
    "vdg": { "vdgChargeC": 2e-6, "vdgVoltage": 150000, "vdgSparkAccum": 1, "…": 0 },
    "peltier": { "peltierNodesK[0]": 241.6, "peltierNodesK[1]": 241.7, "…": 0 },  // an array field, element by element
    "hall": { "hallCarrierType": 1, "hallFieldCoupledT": -1, "…": 0 }
  },
  "wasm": { "mode": 10, "values": [8.25, 0.73, "…"] },  // C++ focus plant (_time, _drive, fields), when it owns it
  "twin": {                         // hardware twin filter (#257, ADR-0019), when an estimator runs
    "version": 1,
    "values": [1, 2, 5, 3, 14.2, "…"], // TwinEstimator block: [layout v, N, NP, M, t, x, P, θ, q, σ, hMax]
    "profile": "tp1;h=…",           // calibration profile in use, or null
    "t": 1843.216                   // board-clock time of the filter's last sample, or null
  }
}
```

Values are numbers: `bool` → 0/1, `enum` → index into the field's `values`,
`nullable` → −1 for null (nullable fields are non-negative setpoints), NaN →
JSON `null`. An **array field** (a `key` with a `count` in the layout — the
Peltier leg's 28 node temperatures) is a `number[]` on the plant and is saved
element by element as `key[0]` … `key[count-1]`, so the values stay flat
numbers; the packed vector and the C++ cross-load carry it the same way.
`restoreSnapshot` ignores devices / keys this build does not know, so a
snapshot from an older catalog still loads what still exists.

### Plant state version

The layout hash says whether a C++ vector is this build's. It cannot say what
an older snapshot's *keyed* values mean once a plant has changed underneath
them. `plantStateVersion` (physics/devices.json → `PLANT_STATE_VERSION`) is
bumped by hand for that, with a migration in
`src/session/plant-snapshot-migrate.ts`. `parsePlantSnapshot` runs the
migrations before anything loads the values and reports each as a warning, so
every caller — the page, the experiment bench, replay keyframes — sees values
of its own version. A snapshot newer than the reader is read best-effort with
a warning; nothing is migrated backwards.

| Version | Change | Migration from the version before |
|---------|--------|-----------------------------------|
| 1 | Original (#224) | — |
| 2 | `peltier` became a current-driven cooler with a resolved leg (ADR-0021) | The two plate temperatures are kept. The cold block takes the cold plate's temperature, the sink the hot plate's, the 24 leg cells the straight line between them. The generator-era voltage / current / power / COP are zeroed; the next step recomputes them. A saved C++ vector for that bench is dropped and the migrated keys are cross-loaded instead. |
| 3 | The C++ `seg` plant became the TypeScript plant's single rotor; its 66 separate rollers are gone (#306). Both gained the layout, the ring polarity and each ring's radial, vertical and spin motion (ADR-0024) | The speed, corona and field are kept. The rollers start where the saved speed has them (on the spacer, or past the release speed against the cage), rolling, with the Searl layout and alternating poles until the operator's own settings reach the plant; the pickup load starts at 100 Ω. A saved C++ vector for the SEG is dropped and the keys are cross-loaded instead. |

## Where the layout comes from

Each device in `physics/devices.json` has a **`state`** block: the ordered list
of everything its step **reads before it writes** — integrators, timers,
phases, accumulators, smoothed outputs and setter-driven knobs — and the C++
plant field each maps to:

```json
"state": {
  "plant": "_vdg",
  "fields": [
    { "key": "vdgChargeC", "cpp": "chargeC" },
    { "key": "vdgSparkAccum", "cpp": "sparkAccum" },
    { "key": "energyLevel", "cpp": null },
    { "key": null, "cpp": "drive" }
  ]
}
```

`key` is the `DevicePhysicsState` key (null: C++-only), `cpp` the plant struct
field or `@member` path (null: TS-only; `@_rollers[].omega` + `count` for
arrays). `type` defaults to `number`; `bool`, `enum` (`values`) and `nullable`
(`cppNull`) say how to encode it. `clearOnLoad` lists derived geometry the next
step rebuilds (Halbach field lines). `npm run codegen:catalog` validates the
block (unique keys / paths, keys that exist on `DevicePhysicsState`, shapes)
and emits the files in the table below.

**`linkFields`** beside `fields` holds the same rows for state that only a
TypeScript session bus uses (the home ↔ scooter link, ADR-0023). They are saved,
rewound and restored like `fields`, but are left out of the layout hash, so adding
one does not make the shipped WASM refuse snapshots. A row with a `cpp` path is an
error there. Restoring a snapshot also switches that link to match how it was saved.

| Output | What |
|--------|------|
| `generated/device-state.ts` | `DEVICE_STATE_LAYOUT`, `PLANT_STATE_PREFIX`, `PLANT_STATE_LAYOUT_HASH`, `DEVICE_CATALOG_HASH` — lazy chunk only |
| `generated/plant-state.h` | `PLANT_STATE_LAYOUT_HASH`, `PLANT_STATE_SIZES[]` |
| `generated/plant-state-impl.h` | `SEGSimulator::plantStateSize / plantSave / plantLoad` (compiled by `cpp/src/plant/plant_state.cpp`) |
| `docs/MODE_MATRIX.md` | the *Snapshot state* table |

The layout hash is FNV-1a over the canonical JSON of every `state` block without
its `linkFields`, so any other layout change — a field added, reordered, retyped — changes it.

## C++ / WASM

The C++ vector for a mode is `[_time, _drive, …fields]`; sizes run from 4
(solar) to 137 (SEG: 66 roller ω + 66 roller angles + 3 ring torques).

| Binding | Signature |
|---------|-----------|
| `SEGSimulator.plantStateSize(mode)` | `int` — 0 for an unknown mode |
| `SEGSimulator.plantSave(mode)` | `int` — writes the vector into the float scratch (`getScratchPtr`), returns its length |
| `SEGSimulator.plantLoad(mode, count, layoutHash)` | `bool` — reads `count` scratch floats; **refuses** a layout-hash mismatch, a wrong count or any non-finite value, leaving the plant untouched |
| `plant_state_layout_hash()` | free function — the hash this binary was built with |

Same scratch ABI as the energy bus — scalars and a scratch pointer only, the
flat C ABI generated from `cpp/abi.json` ([WASM_ABI.md](WASM_ABI.md)).

A plant on the shared integrators ([INTEGRATORS.md](INTEGRATORS.md)) also saves
its adaptive stepper's carry-over — `stepH` / `stepErrOld`, e.g. `ringStepH` /
`ringStepErrOld` — so a restored jumping ring steps on bit-identically on
dopri5. The catalog codegen refuses an `ode` block without those two fields. JS side: `src/wasm/plant-state-io.ts`
(`savePlantState(sim, mode)` / `loadPlantState(sim, mode, values, hash)`).

## Backends

Restore and capture go to whichever instance steps the focus plant:

- **JS** (default) — device `physicsState` objects, through the layout.
- **In-loop WASM** (`?wasmPhysics=1`, `?plantWorker=0`) — the main-thread
  `segWasm` sim_core.
- **Plant worker** (`?wasmPhysics=1`, default) — the worker's own sim_core via
  a `plantSave` / `plantLoad` message pair (`src/session/plant-worker-snapshot.ts`
  over `PlantWorkerHost.snapshotPort()`). The worker handles messages in order:
  a save sees every batch already posted, a load lands before any later one.

Restore bumps `segOperator.epoch` and cancels the worker before writing, then
again after the C++ load, so a batch in flight from before the restore is
dropped rather than applied over it. When the snapshot's own vector matches
this build's layout hash and the focus mode, it is loaded as-is; otherwise (a
JS snapshot on a `?wasmPhysics=1` lab, another build) the focus device's keys
are **cross-loaded** onto the live C++ vector (`cppStateFromKeys`), so C++-only
fields keep their live values. With the C++ plant in charge, capture takes the
focus device's keys from its vector (`keysFromCppState`) — the worker's vector
can be a frame ahead of what the device shows.

Not captured: GPU particles and other visual-only state (pulse-coil
oscilloscope history, field-line geometry), camera, the energy-network edge
allocation (rebuilt next frame), hardware-twin link state. `config` is
recorded, not applied by `restoreSnapshot` — `.lab.json` applies it first.

### Hardware twin: which ω wins

In **closed-loop** twin mode the sensor RPM is written over the SEG plant's ω
every frame (`LabSession.syncHardwareTwin`). A restore would lose to it at
once: the last reading, taken *before* the restore, would overwrite the
restored ω on the very next frame. The rule is **the snapshot at its epoch
boundary, then the next sensor sample**: a restore that carries the operator
calls `session.holdClosedLoopForSnapshot()`, which parks the override until
the bridge reports a sample newer than the restore
(`hardwareBridge.lastSensorUpdate`). The plant integrates on from the
snapshot's ω until then; that next sample — the real rotor, through the filter
— wins again, as closed loop promises. The hardware panel keeps showing the
last reading throughout; a disconnect drops the hold. Open and estimate modes
are untouched (the sim drives the coils, so the snapshot's ω is what they
command).

Since #257 the override is the twin's **filtered** ω (the EKF), not the raw
sample, and it is applied before the plant worker's post as well as after the
step — so the worker integrates from it (the old plant-worker gap is closed).
The snapshot carries the filter too (`twin` block above, ADR-0019 / the
ADR-0015 amendment): x̂, P, θ, Q and R come back bit for bit with the plant,
and on the same board clock the filter continues over the true gap since the
snapshot's last sample (`t`); on another link it continues over one nominal
sample period. An invalid `twin` block is a warning and is skipped; the rest
of the snapshot loads.

`npm run test:twin-snapshot` checks the rule on the real `?mockHardware=1`
transport (MockSerialTransport, its timer stopped and ticked by hand): closed
loop follows the filtered estimate, a restore holds the snapshot's ω over five
frames with no new sample, the next sample takes over from the restored
filter, a mid-run restore brings back t, x̂ and P bit for bit, open loop is
unaffected, and a reconnect starts with no stale hold. `npm run test:twin`
round-trips the block through JSON and `parsePlantSnapshot`.

## Replay take-over

Recording (**Record 10s**) also takes a snapshot keyframe every
`KEYFRAME_PERIOD_S` (2 s) of sample time; **Replay** writes them into the
`.seg-replay.json` as optional `keyframes: [{ t, snapshot }]` (`t` on the
sample clock, `time_s`). In the replay bar, **Take over** restores the keyframe
at or before the scrub cursor, leaves replay and runs live from there. Files
without keyframes (every older replay) load and play exactly as before; the
button just stays disabled. `REPLAY_VERSION` is still 1.

## Timeline

The rewind buffer ([`TIMELINE.md`](./TIMELINE.md)) is built on these vectors:
a keyframe about once a second, plus a log of the steps after it. It lives in
memory only and writes no snapshot JSON.

## Tests — `npm run test:snapshots`

Part of `npm run validate` and the `native-cpp` CI job.

1. **Native** `sim_core_test --mode snapshots`: every C++ mode — run A 90
   frames, save, load into a fresh B, step both 90 more → bit-identical every
   frame; a wrong hash, short vector and NaN are refused and leave B as it was.
2. **Shipped WASM** (`src/wasm/sim-core`, in Node): the same for all 13 modes
   through the scratch ABI, plus the hash-mismatch refusal.
3. **TS plants** (all 16): save → JSON → load into a fresh state → step →
   every saved value bit-identical (array fields element by element), compared every frame (a missed spark
   accumulator diverges for one window and then re-converges), at four save
   points per plant.
4. **Cross-load** JS → C++ over every native golden case: JS runs the case's
   frames, its snapshot is cross-loaded into C++, both run the frames again →
   within the `test:golden` ε (rel 2e-4; the `transformerVp` zero-crossing
   override). Worst key today ~8e-5.

`npm run test:peltier` covers array state (keyed, packed, through the C++
vector) and the version-1 migration. `npm run test:plant-worker` covers the worker message pair;
`npm run test:twin-snapshot` the closed-loop rule above; one Playwright test
(`Plant snapshots (#224 §2)`) restores a steady operating point and checks
telemetry is there at once.

## Adding a field

Add it to the device's `state` block (an array: a `[]` cpp path with a
`count`, and a `key` if the TS plant holds it too), run `npm run codegen:catalog`, rebuild
the WASM if a `cpp` path changed (`npm run wasm:build`, the emsdk pinned in
`config/toolchain.json`), and run
`npm run test:snapshots`. A field the step reads but the block misses shows up
there as a divergence. If the change alters what existing keys *mean*, bump
`plantStateVersion` and write the migration (above).
