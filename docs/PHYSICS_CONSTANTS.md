# Physics constants — single source of truth

Numeric physics constants shared across TypeScript, C++, and WGSL are authored once in
[`physics/constants.json`](../physics/constants.json) and emitted by codegen.

## Regenerate

```bash
npm run codegen:constants   # write generated/*
npm run check:constants     # CI: fail if outputs are stale
```

Outputs:

| File | Consumer |
|------|----------|
| `generated/physics-constants.ts` | TS modules (`ValidatedConstants.ts`, `scientific-data.ts`, …) |
| `generated/physics-constants.js` | JS imports (Vite resolves from repo root) |
| `generated/constants.h` | `cpp/src/sim_core.h` and `cpp/src/plant/*.h` (`PhysicsConstants`, plant classroom numbers) |
| `generated/constants.wgsl` | Reference copy |
| `src/shaders/generated/constants.wgsl` | `#include "generated/constants.wgsl"` in WGSL |
| `generated/seg-layers.ts`, `src/shaders/generated/seg-layers.wgsl` | `segLayers`: the SEG's four layers (rollers, stator rings, masses, both renderers) |
| `generated/seg-layer-sources.ts` | The citation of each `segLayers` value — read by the lazy ring panel only |

**Do not hand-edit generated files.** Change `physics/constants.json` and rerun codegen.

Every classroom plant's ODE numbers emit into TS and C++ from the same JSON
block. Plugin files and plant structs re-export / default from those
objects — **do not re-literal the numbers**, and do not re-derive them in a
constructor either (that is how the homopolar axial field drifted).

| JSON block | TS export | C++ struct |
|------------|-----------|------------|
| `vdg` | `VDG` | `power_gen::VdgConstants` |
| `hall` | `HALL`, `HALL_CARRIER_PROFILES` | `power_gen::HallConstants` |
| `transformer` | `TRANSFORMER` | `power_gen::TransformerConstants` |
| `peltier` | `PELTIER` (alias `PELTIER_PARAMS`) | `power_gen::PeltierConstants` |
| `mhd` | `MHD` (alias `MHD_PARAMS`) | `power_gen::MhdConstants` |
| `maglev` | `MAGLEV` | `power_gen::MaglevConstants` |
| `homopolar` | `HOMOPOLAR` | `power_gen::HomopolarConstants` |
| `lorentzSled` | `LORENTZ_SLED` (alias `LORENTZ`) | `power_gen::LorentzSledConstants` |
| `pulseCoil` | `PULSE_COIL_CORE` (alias `PULSE_COIL`) | — JS-only plant |
| `halbachViz` | `HALBACH_VIZ` | — JS-only plant |
| `dropTube` | `DROP_TUBE` | — JS-only plant |
| `segLayers` | `SEG_LAYERS`, `ROSCHIN_RING` | — not in `constants.h`: no plant reads it (docs/SEG_GEOMETRY.md) |

Pulse-coil, halbach-viz and drop-tube have no `wasmMode` by design (ADR-0002;
the drop tube's answer is algebraic), so codegen emits TS for them only.
`validatePhysicalAnchors` also refuses a `dropTube` block whose wall is not
thin (`w < a/4`, the model's assumption), whose magnet does not fit the bore,
or whose default σ falls outside its own slider range.

Each block carries the **drive shaping** its equations use (`bFieldBaseT` /
`bFieldSpanT`, `gapTargetBaseM` / `gapTargetSpanM`, `rpmMax`, the clamp
bounds, …) as well as the SI parameters. Those shaping numbers appear in
both plants' step functions, so leaving them as literals is the same drift
risk as leaving out a resistance.

## Physical anchors (codegen refuses a wrong μ0)

`npm run codegen:constants` (and so `check:constants`) fails unless
`physical.MU_0` is 4π×10⁻⁷ H/m to 1e-6, `EPSILON_0` agrees with 1/(μ0 c²), and
`segMagnet.magnetizationAm` equals Br/(μ0 μr). μ0 was once committed as
1.2566e-**7**; every dipole field and energy density derived from it was 10× off
and nothing failed, because the plants, the shaders and the golden all agreed
with the typo. The anchor ties the JSON to a value checkable from first
principles. After changing it the prebuilt `src/wasm/sim-core/sim_core.*` is stale
until CI rebuilds it (`build-wasm.yml` commits it back on `main`).

## JS ⇄ WASM golden

`npm run test:golden` (in `npm run validate`) is what keeps the two plants
honest. `cpp/build/sim_core_test --mode golden` replays every **dual**
device — catalog `wasmMode` set *and* a TS fallback plant: peltier, mhd,
maglev, homopolar, transformer, vdg, hall, lorentz-sled, jumping-ring —
from a fixed seed, printing the schedule it used (drive / frames / dt) and
its catalog `telemetryKeys`. `scripts/tests/golden.test.mjs` steps the TS
fallback over exactly that schedule and diffs every key.

The native run is authoritative for the schedule, including dt: it emits
the float32-rounded `1/60` at full double precision so the JS plant
integrates the same number. **Add a case to `GOLDEN_CASES` in
`cpp/src/standalone/standalone_golden.cpp`**, not to the Node script.

**ε.** Both plants run the same equations over the same schedule, so the
only expected difference is arithmetic width — C++ integrates in `float`,
JS in `double`:

```
|a − b| ≤ max(ABS_EPS, REL_EPS · max(|a|, |b|))     REL_EPS = 2e-4, ABS_EPS = 1e-9
```

Most keys sit one to two orders of magnitude inside it; the adaptive plants
(jumping ring, Peltier leg) come closest, at a few 1e-5, because a float32
and a float64 run take the same steps but not bit-identical ones. So 2e-4 is
several times headroom. A failure at this tolerance means the *models* have
drifted apart, not that rounding accumulated — go and find the term that
differs. `PER_KEY_EPS` in the script records the few keys that need a
different bound, each with its reason (a value sampled at a zero crossing; a
small difference of large heat flows computed from float32 temperatures);
keep that list short.

The script also fails when a dual device has no native case, when the
native side emits a case with no JS plant wired up, and when a native key
is not in the catalog's `telemetryKeys` — so a 15th plant cannot land
without a golden.

### SEG drive law

The SEG rotor is one normalised speed `w` (`segOmega`; 1 = 3000 rpm at the
inner ring), stepped by the same law in `src/physics/seg-roller-plant.ts` and
`cpp/src/plant/seg_rotor.cpp`:

```
dw/dt = (drive · field − drag(w)) / (heft · timeScaleS)
drag(w) = eddyK · w / (1 + w / eddySpeedArm) + viscK · w
field   = fieldBase + fieldSpan · excitation
```

The numbers are `segDrive` in `physics/constants.json`. They are assumed and
tuned so that full drive at full field settles at `w = 1`; `heft` is derived
from `segLayers`. The drag factor is taken at the old speed and applied to the
new one, so at drive 0 a step can only lose speed.

`segOperator.physics` is the only SEG state. With `?wasmPhysics=1` and the SEG
in focus (or the overview), `segWasm.stepSeg` writes it into the C++ `SegState`,
steps, and reads it back; the JS law does not run as well. Any other focus steps
the SEG in JS. `scripts/tests/seg-plant.test.mjs` compares both and checks that
nothing gains speed without drive.

`segHold` in `physics/constants.json` has the support that holds the rollers where
magnetism cannot: friction on the spacer track, rolling and bearing losses, how far the
cage lets them move, how fast such a motion dies away. All of it is assumed. The magnet
forces themselves are computed: `npm run codegen:seg-forces` integrates them for every
layout preset into `generated/seg-forces.{h,ts}`, and `check:seg-forces` fails when that
table no longer matches the layer table or a preset
([ADR-0024](./adr/0024-seg-magnetic-hold.md)).

### Adding a plant

1. Put its numbers in a `physics/constants.json` block and emit them from
   `scripts/codegen-physics-constants.mjs` into both TS and C++.
2. Write the TS fallback as a port of the C++ plant, not a second model.
3. Add a `GOLDEN_CASES` row and the matching `PLANTS` entry in
   `scripts/tests/golden.test.mjs`.
4. `npm run validate`.

Device **identity** (shader vs WASM mode numbers) is a separate catalog:
[`physics/devices.json`](../physics/devices.json) → `npm run codegen:catalog` /
`npm run check:catalog`. See [`MODE_MATRIX.md`](MODE_MATRIX.md) and ADR-0008.

## What belongs in JSON vs elsewhere

| In `constants.json` | Elsewhere (intentionally) |
|---------------------|---------------------------|
| CODATA μ₀, ε₀, G, k_B, e, c, π | Layout ring counts / radii presets → `src/seg-layout.ts` `PRESET_DEFS` |
| SEG NdFeB Br, μ_r, reference roller geometry | Per-preset world scale, flux-line counts → `seg-layout.ts` + `SEGLayoutUniforms` |
| Kelvin / Heron / LED–solar core efficiencies | Solar bench render-only tuning → catalog `solar` device |
| Every classroom plant's ODE defaults + drive shaping | Scene/render scales (e.g. halbach-viz `SCENE_SCALE`, `LORENTZ_SCENE`) — device-local render units, not physics |
| Particle byte strides (16 / 32 B) | WGSL struct definitions → `src/shaders/common/*.wgsl` |

The SEG's rollers, in both plants, are the active layout preset's (`src/seg-layout.ts`);
their masses and magnet forces are generated from it into `generated/seg-forces.{h,ts}`
(`npm run codegen:seg-forces`).

## Particle layouts

| Struct | Bytes | Floats | Where |
|--------|-------|--------|-------|
| **GpuParticle** | 16 | 4 (vec3f + phase) | WebGPU instance buffers, `device-geometry.ts` |
| **SimParticle** | 32 | 8 | WASM `sim_core`, `common/particle.wgsl` |
| **PipeParticle** | 32 | 8 | Energy pipes, `common/pipe-particle.wgsl` |
| **FieldParticle** | 32 | 8 | Field-line advection, `common/field-particle.wgsl` |

C++ `static_assert` and TS `assertParticleLayouts()` guard the 16/32-byte contract;
`src/main.ts` calls `assertParticleLayouts()` once at bootstrap.

### Which stride crosses which boundary

The two particle layouts are **deliberately not unified**: interactive GPU
particles are 16 B `GpuParticle`, WASM particles are 32 B `SimParticle`.
Unifying them is a format change touching every compute pass and seed path,
so each boundary instead states which layout (if any) it carries:

| Boundary | Carries | Stride | Notes |
|----------|---------|--------|-------|
| Plant worker → main (`plant-worker-protocol.ts`) | Packed mode-plant scalars + SEG roller state | f32 scalars, then `rollerExportStride` = **4** floats `[angle, ω, radius, height]` × N | **No particles.** The worker steps the plant only; interactive particles stay on the GPU |
| Main → GPU (interactive particles) | `GpuParticle` | **16 B** (4 floats) | Seeded in `device-geometry.ts`, advected by `passes/particle-compute.wgsl`; struct in `common/particle.wgsl` |
| WASM `sim_core` heap (`getParticleFloatView`) | `SimParticle` | **32 B** (8 floats) | Zero-copy `HEAPF32` view on the **main-thread** instance; used by the debug-panel diff and offline paths, never uploaded as GPU instances |
| Offline worker (`wasm-offline-worker.ts`) | Telemetry CSV rows | — | Steps its own `sim_core` particles internally; returns rows, not particles |

Rule of thumb: if a new path ever needs WASM particles on the GPU, add a C++
export that packs straight to the 16 B `GpuParticle` layout (so neither thread
inflates to 32 B only to drop half) rather than teaching the render path the
32 B struct. No such path exists today, so no 16 B export ships yet.

## Scene-unit scaling

The visualizer uses **scene units**, not 1:1 metres on screen:

1. **Layout presets** (`seg-layout.ts`): each preset has `worldScale` (e.g. Searl = 2, Roschin = 4).
   Real-metre reference dimensions from `segRollerComposite` in JSON are multiplied by preset scale.
2. **WASM gravity**: `sim_core.cpp` applies fractional `G` (e.g. `G * 0.35`) for stable scene motion.
3. **μ₀ and Br** are always SI/CODATA — field magnitudes are physically consistent; distances are scene-scaled.

See `SCENE_SCALING` in generated TS for documented preset examples.

## Changing Br (acceptance check)

1. Edit `physics/constants.json` → `segMagnet.Br`
2. `npm run codegen:constants`
3. Verify: TS (`SEG_MAGNET.Br`), C++ (`PhysicsConstants::Br_DEFAULT`), WGSL (`SEG_BR`) all update.
4. `npm run validate`
