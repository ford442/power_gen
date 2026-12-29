# Telemetry architecture

## Single write path

```
segOperator.step()          ─┐
device physics (per id)      ─┼→ telemetryHub.publishFrame() → subscribers
scientific derived fields   ─┘
```

| Writer | Module |
|--------|--------|
| SEG plant (drive, ω, computeTelemetry) | `seg-operator-state.ts` |
| Multi-device frame publish | `multi-device-visualizer.ts` (WebGPU) |
| Multi-device frame publish | `renderers/webgl2/index.js` |

| Subscriber | Role |
|------------|------|
| `seg-operator-panel.ts` | Dashboard LED tiles, RPM gauge, footers |
| `scientific-ui/` `ScientificUIManager` | Floating physics gauges (optional) + generic catalog gauge strip |

**Do not** write RPM/voltage/current/power DOM from the visualizer. Publish to the hub instead.

## API

```js
import { telemetryHub, TelemetryHub } from './telemetry-hub.js';

// After physics each frame:
telemetryHub.publishFrame({
  dt,
  view: 'seg' | 'heron' | 'overview' | …,
  renderer: 'webgpu' | 'webgl2',
  devicePhysics: TelemetryHub.collectDevicePhysics(this.devices),
  scientific: { particleFlux, maxFieldMagnitude, avgEnergyDensity, … },
  // optional:
  energyNetwork: { couplingEnabled, labBudgetW, totalAllocatedW, residualW },
  hardwareTwin: {
    connected: true,
    mock: true,
    twinMode: 'shadow',
    sensorRpm, sensorPhase,
    shadowResidual: { phaseErrorDeg, rpmError }
  }
});

// UI:
const unsub = telemetryHub.subscribe((snap) => {
  // snap.seg — RPM, V, I, P, fieldSim, …
  // snap.devices.heron / kelvin / solar
  // snap.scientific
  // snap.meta — uncertainty for B_surface, energy density, torque
});
```

## Units and uncertainty

| Quantity | Unit | Meta |
|----------|------|------|
| B-field (display) | T | `snap.meta.B_surface` (ValidatedConstants / scientific-data) |
| Energy density | J/m³ in hub; scientific gauge shows kJ/m³ | `snap.meta.energyDensity_surface` |
| Torque | N·m | `snap.meta.torque_inner` |
| Particle flux | particles/s (proxy) | chores `reduce_f32` over device particle counts × speed |
| Lab energy sum / RMS | 0–1 scalars | chores reduce of per-device `energyLevel` (`snap.scientific.labEnergySum`) |
| Battery SOC | 0–1 in devices.solar | — |
| Lab bus `powerInW` / `powerOutW` | W (simulated) | `snap.devices[id]` via `EnergyNetwork` — **not metrology** |
| Lab bus efficiency | % | `snap.devices[id].efficiency` — SEG uses operator model when coupled |
| Energy network summary | W | `snap.energyNetwork` — budget, allocated, residual |
| Nameplate watts (non-SEG) | W | `physics/constants.json` → `energyNetwork.deviceNameplateWatts` — `simulatedOrderOfMagnitude: true`. `pulse-coil` (3.6 W) is derived, `C·V²/(4τ)` from the `pulseCoil` recharge constants, and checked by `npm run test:coupling` |

`SEG_SPEC` in `seg-operator-state.ts` is aligned with `ValidatedConstants` / `SEG_DATA`.

### Per-device catalog telemetry keys

Every non-SEG device publishes its catalog `telemetryKeys` as
`DeviceTelemetrySnap` fields on `snap.devices[id]`. Labels, units, precision and
CSV column names live with the key in
[`physics/devices.json`](../physics/devices.json) and are emitted into
`generated/device-catalog.ts` as `DEVICE_TELEMETRY_FIELDS`:

| Device | Keys (unit) | CSV columns |
|---|---|---|
| `heron` | `heronHead` (m), `heronHeadMax` (m), `heronVExit` (m/s), `heronFlowRateLmin` (L/min), `heronPressureKPa` (kPa), `heronJetIdealM` (m, v²/2g), `heronJetHeightM` (m, read back from the liquid solver; 0 = not measured) | `heron_head`, … |
| `kelvin` | `kelvinV` (V), `kelvinVoltageN` (%), `kelvinVbreak` (V), `kelvinE` (V/m), `kelvinSparkTimer` (s), `kelvinLandedShare` (% of the drops landing in the collectors — what the plant is charged with; 100 while nothing measures it) | `kelvin_v`, … |
| `solar` | `batteryCharge` (%) | `battery_charge` |
| `peltier` | `peltierHotK` (sink-side plate) / `peltierColdK` (load-side plate) / `peltierDeltaT` (K), `peltierVoltage` (V, terminal), `peltierCurrent` (A, signed), `peltierPowerW` (W, electrical **input**), `peltierCOP` (cooling, `Q_c / P_in`), `peltierQcW` / `peltierQhW` (W, heat pumped / rejected) | `peltier_hot_k`, … |
| `mhd` | `mhdFlowU` (m/s), `mhdBFieldT` (T), `mhdHartmann`, `mhdVoltage` (V), `mhdCurrent` (A), `mhdPowerW` (W) | `mhd_flow_u`, … |
| `maglev` | `maglevGapMm` (mm), `maglevFieldT` (T), `maglevLiftN` (N), `maglevRpm` (RPM) | `maglev_gap_mm`, … |
| `pulse-coil` | `pulseCoilCurrentA` (A), `pulseCoilVCap` (V), `pulseCoilBPeakT` (T), `pulseCoilArmatureMm` (mm) | `pulse_coil_current_a`, … |
| `homopolar` | `homopolarRpm` (RPM), `homopolarEmfV` (V), `homopolarCurrentA` (A), `homopolarFieldT` (T) | `homopolar_rpm`, … |
| `halbach-viz` | `halbachSegmentCount`, `halbachMagAngleDeg` (°), `halbachPeakBT` (T), `halbachPeriodM` (m), `halbachDipoleForceN` (N) | `halbach_segment_count`, … |
| `transformer` | `transformerVp` / `transformerVs` (V), `transformerIpA` / `transformerIsA` (A), `transformerK`, `transformerFluxN` (Wb) | `transformer_vp`, … |
| `vdg` | `vdgVoltage` (V), `vdgBeltMps` (m/s), `vdgChargeC` (C), `vdgSparkHz` (Hz) | `vdg_voltage`, … |
| `hall` | `hallVoltage` (V), `hallCurrent` (A), `hallFieldT` (T), `hallCoeff` (m³/C) | `hall_voltage`, … |
| `lorentz-sled` | `lorentzSledVms` (m/s), `lorentzCurrentA` (A), `lorentzFieldT` (T), `lorentzForceN` (N), `lorentzPositionM` (m) | `lorentz_sled_vms`, … |
| `jumping-ring` | `ringHeightM` (m), `ringCurrentA` (A), `ringPrimaryIA` (A), `ringForceN` (N), `ringCouplingK` | `ring_height_m`, … |
| `drop-tube` | `dropTubeVMps` (m/s), `dropTubeTerminalVMps` (m/s; `NaN` at σ = 0), `dropTubeDragN` (N), `dropTubeEddyIA` (A), `dropTubeDepthM` (m) | `drop_tube_v_mps`, … |
| `home-solar` | `homeSolarPvW` (W, AC), `homeSolarSoc` (0..1, shown %), `homeSolarBatteryV` (V), `homeSolarBatteryA` (A, + charging), `homeSolarLoadW` (W), `homeSolarGridW` (W, + import), `homeSolarEfficiency` (0..1), `homeSolarYieldKwh` (kWh since midnight), `homeSolarForecastKwh` (kWh, whole day at this clarity) | `home_solar_pv_w`, … |
| `e-scooter` | `scooterSpeedKmh` (km/h), `scooterSoc` (0..1, shown %), `scooterBatteryV` (V), `scooterBatteryA` (A, + charging), `scooterBatteryTempC` (°C), `scooterMotorW` (W at the bus, + motoring / − regen), `scooterRegenW` (W reaching the bus from braking), `scooterSolarW` (W, deck), `scooterAuxW` (W, extra generator), `scooterBrakeHeatW` (W, friction disc), `scooterRecoveredWh` (Wh this trip), `scooterWhPerKm` (trip, net), `scooterRegenEff` (0..1, braking energy recovered) | `scooter_speed_kmh`, … |

`seg` is the one exception: its `telemetryKeys` (`rpm`, `omega`, `voltage`, …)
live on `SegOperatorTelemetry` (`snap.seg`), not on `snap.devices.seg` — the two
namespaces documented in [`MODE_MATRIX.md`](MODE_MATRIX.md), which carries the
full generated key/unit table.

**Honesty:** these are simulated plant values, exactly like energy-pipe watts and
nameplates (ADR-0004, [`DEVICE_GALLERY.md`](DEVICE_GALLERY.md)). Hall millivolts
and sled m/s are model output, not calibrated instrument readings — the
formatter attaches units, not a metrology claim.

#### Consumers

| Consumer | Module |
|---|---|
| Value formatting (units, SI prefixes, precision) | `src/telemetry/telemetry-fields.ts` — `formatTelemetryValue` |
| Focus footer + right-panel readout cells | `seg-operator-panel.ts` — one catalog-driven path, no per-device branch |
| Floating gauge strip | `scientific-ui/gauges/catalog-gauge-strip.ts` — one generic strip, not a gauge class per device |
| CSV / JSON export + replay | `src/telemetry/telemetry-schema.ts` — `TELEMETRY_CSV_DEVICE_COLUMNS`, `devicePhysicsFromRow` |

Adding a device to `physics/devices.json` (with its `telemetry` label/unit/digits
block) and running `npm run codegen:catalog` widens all four — `check:catalog`
fails if a key has no unit, if two keys collide on a CSV column, or if
`telemetry-schema.ts` stops deriving its columns from the catalog.

The existing SEG gauges (field, energy density, torque, particle flux) keep
owning SEG focus; the generic strip hides itself in SEG and overview.

### Residual definition

When coupling is enabled, the lab bus tracks:

- **labBudgetW** — sum of enabled devices’ simulated `powerOutW` (SEG from operator telemetry; others from `energyLevel × nameplate`).
- **totalAllocatedW** — sum of watts assigned to pipe edges after per-source budget clamping.
- **residualW** — `labBudgetW - totalAllocatedW` (unallocated source watts in the accounting model).

This is **not** a multi-physics energy conservation check (ΣP ≠ 0). Phase C may surface large residuals in a dev overlay.

### WASM bus path

With `?wasmPhysics=1` and `?energyCoupling=1`, `EnergyNetwork` delegates allocation to `sim_core` via `segWasm.updateEnergyNetwork()`. Pipe glow smoothing stays in JS; WebGPU and WebGL2 share the same clamp. Pure JS allocation remains the fallback when WASM is off.

## Energy pipes vs electrical telemetry

Overview **energy pipes** are a separate visual channel from SEG electrical output:

| Mode | Behavior |
|------|----------|
| **Visual only** (default) | Pipe glow ∝ source `energyLevel` (0–1). No watt clamping. |
| **Coupled** (`?energyCoupling=1` or debug panel) | Outgoing pipe demand is scaled so Σ allocated W ≤ source `powerOutW` per device. |

**Important:** Pipe intensity and `powerInW`/`powerOutW` on non-SEG devices use **simulated nameplate estimates** from `physics/constants.json` (`energyNetwork.deviceNameplateWatts`, flagged `simulatedOrderOfMagnitude`). Do not treat glow or bus fields as measured lab metrology. See ADR-0004 and the overview disclaimer (`#energyNetworkDisclaimer`).

In **coupled** overview mode, the disclaimer shows budget, allocated, residual W, and allocation efficiency. When `|residualW|` exceeds ~15% of budget (min 50 W), the banner turns warning-red — still simulated, not metrology.

```js
// Optional per-frame publish (WebGPU / WebGL2 render loops):
telemetryHub.publishFrame({
  …,
  energyNetwork: {
    couplingEnabled,
    labBudgetW,
    totalAllocatedW,
    residualW,
    devices: { seg: { powerInW, powerOutW, efficiency }, … }
  }
});
```

## Field coupling (lab **B** bus)

Separate from the energy bus above, and on its own switch: `?fieldCoupling=1`
(or `localStorage seg-field-coupling`, or the **Lab field coupling** checkbox in
the operator panel / debug panel). Mixing watts and tesla into one toggle would
let `?energyCoupling=1` quietly claim the field estimates are live too, so
`FieldNetwork` (`src/renderers/shared/field-network.ts`) carries its own flag.

| Mode | Behavior |
|------|----------|
| **Local** (default) | Every destination keeps its own bench **B**: `hall` derives it from the shared drive control, `lorentz-sled` from its panel slider. An isolated classroom. |
| **Coupled** (`?fieldCoupling=1`) | Destination `B = clamp(sourceEstimate, destination min/max)`. The operator panel names the source device; the overview line (`#fieldCouplingDisclaimer`) lists every live link and its value. |

| Edge | Source key | Destination | Clamp |
|------|-----------|-------------|-------|
| `halbach-viz` → `hall` | `halbachPeakBT` (dipole-superposition peak) | `hallFieldCoupledT` → `hallFieldT` | `0 … HALL.bMaxT` (0.65 T) |
| `mhd` → `lorentz-sled` | `mhdBFieldT` (drive-scaled channel field) | `lorentzFieldT` | `0 … LORENTZ.fieldTMax` (1.2 T) |
| `homopolar` → `hall` | `homopolarFieldT` (disc axial magnet, 0.55 T) | `hallFieldCoupledT` → `hallFieldT` | `0 … HALL.bMaxT` (0.65 T) |

**One live source per destination, in table order.** A Hall strip sits in one
magnet gap at a time, so B is never summed: `halbach-viz` owns `hall`, and
`homopolar` takes it only while Halbach is switched off. The losing edge is
reported with `active: false, shadowedBy: 'halbach-viz'` and writes nothing.

**Important:** both source numbers are themselves lumped simulated estimates.
Coupling propagates one simulated estimate into another simulated plant — it
adds pedagogy, not metrology, and it is **not** a Maxwell / FEM / FDTD solve
(the only wave solver in the lab is the pulse-coil FDTD slice, ADR-0010). The
same voice as the ADR-0004 pipes; see ADR-0011.

`lorentz-sled`'s slider setpoint is parked in `lorentzFieldLocalT` while coupled
and restored verbatim when coupling is switched off, so toggling the bus never
silently loses a bench value.

### Both plants respect the setpoint

`LabSession.stepPlant` runs `FieldNetwork.update()` **before** any plant steps,
so the JS fallback and the C++ plant step from the same **B**:

- **JS** — `stepHallPhysics` smooths toward `hallFieldCoupledT` when set
  (`hallFieldTargetT`), else toward `drive × bMaxT`; `stepLorentzSledPhysics`
  reads `lorentzFieldT` as it always did.
- **WASM** — `syncWasmFocusKnobs` pushes `segWasm.setHallFieldCoupledT(T)`
  (negative clears it) and `setLorentzFieldT(T)` each frame.

`scripts/tests/golden.test.mjs` covers both paths: the native `--mode golden`
run emits a `hall-coupled` and a `lorentz-sled-coupled` case alongside the
default ones, and the JS fallback is stepped with the same setpoints seeded.

### Hub snapshot

`telemetryHub.getSnapshot().fieldNetwork` carries the bus:

```js
{
  couplingEnabled: true,
  links: {
    'halbach-viz->hall': {
      from: 'halbach-viz', to: 'hall', label: 'Halbach peak |B| → Hall strip',
      sourceT: 1.418,   // raw source estimate, T
      appliedT: 0.65,   // after the destination clamp, T
      clamped: true,    // source fell outside the destination range
      active: true      // coupling on and both endpoints enabled
    },
    'homopolar->hall': { …, active: false, shadowedBy: 'halbach-viz' },
    'mhd->lorentz-sled': { … }
  }
}
```

While a destination is focused, the session keeps every field source into it
stepping (JS plant, physics only), as it does for the charge bus below — so
changing the Halbach segment count with the Hall strip focused moves the
coupled B, rather than leaving it at whatever the array held when the view
changed. The headless experiment bench applies the same rule
(docs/EXPERIMENTS.md).

## Charge coupling (lab **V** bus)

The third bus, on its own switch again: `?chargeCoupling=1` (or `localStorage
seg-charge-coupling`, or the **Lab charge coupling** checkbox in the operator
panel / debug panel). Kelvin and the Van de Graaff share no B, so they are not
a `FieldNetwork` edge. `ChargeNetwork`
(`src/renderers/shared/charge-network.ts`) moves one voltage estimate between
them — ADR-0013.

| Mode | Behavior |
|------|----------|
| **Isolated** (default) | `kelvinSeedCoupledV = null`. Kelvin climbs from its own start-up imbalance; the VdG is untouched. |
| **Coupled** (`?chargeCoupling=1`) | `kelvinSeedCoupledV = clamp(vdgVoltage · r_sphere / d, 0, kelvinVbreak)`. The Kelvin induction term sees `V + V_seed`, so with water flowing the dropper **charges faster and sparks sooner**; at drive 0 the seed does nothing. The operator panel (`#chargeCouplingSource`) names the source and both voltages; the overview line (`#chargeCouplingDisclaimer`) lists the live seed. |

| Edge | Source key | Destination | Estimate | Clamp |
|------|-----------|-------------|----------|-------|
| `vdg` → `kelvin` | `vdgVoltage` (sphere Q/C) | `kelvinSeedCoupledV` | `V · 0.14 m / 1.0 m` (`VDG.sphereRadiusM / CHARGE_COUPLING.vdgToKelvinSeparationM`) | `0 … kelvinVbreak` (60 kV) |

**Important:** `d` is a declared classroom bench separation in
`physics/constants.json`, not the scene layout and not a measurement, and
`V·r/d` is the far-field potential of a lone sphere — no floor, no image
charges, no Laplace solve, no circuit. One simulated voltage is propagated into
another simulated plant; the kilovolts are not calibrated.

`LabSession.stepPlant` runs `ChargeNetwork.update()` → `FieldNetwork.update()`
→ plant step, so the JS Kelvin plant and the C++ one (`segWasm.setKelvinSeedV`,
negative clears) step from the same seed. While Kelvin is focused the session
keeps the off-focus VdG plant charging (physics only), otherwise the seed would
be frozen at whatever the sphere held when the view changed. The native golden
emits `kelvin` and `kelvin-seeded` cases, so both plants are held to the same
numbers under the seed.

```js
telemetryHub.getSnapshot().chargeNetwork
// {
//   couplingEnabled: true,
//   links: {
//     'vdg->kelvin': {
//       from: 'vdg', to: 'kelvin',
//       sourceV: 86000,    // sphere voltage, V
//       estimateV: 12040,  // V · r/d, before the clamp
//       appliedV: 12040,   // seed written to the Kelvin plant, V
//       maxV: 60000,       // Kelvin breakdown clamp
//       clamped: false,
//       active: true
//     }
//   }
// }
```

## Home and scooter link (energy, the home AC bus)

The fourth bus, on its own switch: `?homeMobility=1` (or `localStorage
seg-home-mobility`, or **Home and scooter** in the operator panel).
`MobilityNetwork` (`src/mobility/network.ts`, a lazy chunk) is the only one that
**transfers** energy: the scooter's charger is part of the home bench's load, and
the same energy, less 10 % charger loss, reaches the scooter's pack — ADR-0023.
The bus takes any bench with an `acPort` in the catalog; today that is the scooter.

| Mode | Behavior |
|------|----------|
| **Isolated** (default) | Both benches run alone, each on its own clock (720 × and real time). |
| **Linked** | One clock for both: 720 × parked, 120 × riding. The scooter commutes 2 × 10 km a day and charges at home (4 A, then 54.6 V). PV and battery serve the house and the charger first; the grid covers the rest. |

Running totals since the ledger started are plant state and CSV columns
(`exportOnly`: exported, replayed and analysed, but not among the focused bench's
readouts):

| Bench | Totals, kWh |
|-------|-------------|
| `home-solar` | `homeLedgerPv{House,Battery,Grid,Scooter}Kwh`, `homeLedgerBattery{House,Scooter}Kwh`, `homeLedgerGrid{House,Scooter}Kwh` |
| `e-scooter` | `scooterLedger{Charger,Deck,Generator,Regen,Road,Heat}Kwh`, and `scooterLedgerKm` (km) |

The two live powers are `homeSolarScooterW` (AC, at the wall) and
`scooterChargerW` (DC, at the pack). House and charger flows balance to
1 × 10⁻⁹ kWh over a day, the scooter to 0.2 % (`npm run test:home-mobility`).

**Important:** simulated, not metrology. The split between house and charger is a
convention (each source is shared in proportion to the draw), and no other bench
feeds the link.

## Export & replay (P2)

Ring-buffer sampling lives on `telemetryHub.sampler` (1–60 Hz). UI: left sidebar **Telemetry Export**.

| Action | API |
|--------|-----|
| Record 10s sim time | `telemetryHub.startRecording(10, hz)` or **Record 10s** button |
| Download CSV | `window.exportTelemetryCsv()` — columns in `src/telemetry/telemetry-schema.ts`: the SEG/lab-bus base set (including optional `phase_error_deg`, `rpm_error`, `voltage_error_v`, `current_error_a`, `energy_residual_w`, `hw_connection_state`) followed by every catalog device column (`hall_voltage`, `lorentz_sled_vms`, …) |
| Config JSON | `window.exportConfigJson()` — constants + layout + operator setpoints |
| WASM offline 10s | **WASM 10s** — worker runs `SEGSimulator` headless, same CSV schema |
| Replay file | v1 JSON: seed, layout presets, speed curve + samples (`src/telemetry/replay-format.ts`). Samples are CSV v2 rows, so a replay round-trips plugin telemetry, not only SEG RPM. Optional `keyframes: [{ t, snapshot }]` — plant snapshots taken every 2 s while recording ([SNAPSHOTS.md](SNAPSHOTS.md)) |
| Replay scrubber | `?replay=1` or debug **Show replay scrubber** — drag-drop / file picker, play-pause-step. Parses in `src/workers/replay-worker.ts`. CSV load reconstructs a minimal replay. Live `publishFrame` and `segOperator.step()` are bypassed; gauges read injected hub snapshots. |
| Benchmark pack | `window.exportBenchmarkPack()` — profiler FPS/memory snapshot |
| Particle readback | `window.captureParticleSubset({ deviceId, maxCount })` (WebGPU, debug) |
| Analyse a recording | **Analysis** button or `window.openAnalysis()` → **+ Current recording** turns the sampler rows into a run (`time_s` → `t`, CSV columns → catalog keys) for time / X–Y / spectrum plots, fits and CSV / PNG export — [`ANALYSIS.md`](./ANALYSIS.md) |

`TELEMETRY_CSV_VERSION` is **2** — v2 appended the per-device catalog columns
after the base set. A v1 file still loads: `csvToRows` matches columns by name
and defaults the missing device columns to 0, so those devices simply replay
idle.

Native C++ export (same CSV header — `cpp/src/telemetry_export.h` builds it from
the base literal plus the generated `TELEMETRY_CSV_DEVICE_COLUMNS`, and the
SEG-only driver writes zeros for the columns it has no plant for):

```bash
cd cpp && make native   # smoke + writes build/seg_telemetry.csv
./build/sim_core_test --export-csv 10 output.csv 10
```

Deterministic particles: set **RNG seed** in export panel or `localStorage seg-sim-seed`.

### Replay playback

1. Record with **Record 10s**, then **Replay** to download `.seg-replay.json` (or **CSV**).
2. Open `?replay=1` (or the debug-panel button) and load the file — parse runs in a Web Worker.
3. Scrub / play / step. The header shows a **REPLAY** badge; `telemetryHub.getSnapshot().replay` is set; the sampler does not record replay frames. Device columns in the samples are fed back through `publishFrame({ devicePhysics })`, so `snap.devices.hall` / `vdg` / `lorentz-sled` restore alongside SEG.
4. **×** exits replay and live plant / telemetry resume.
5. **Take over** (files recorded with snapshot keyframes) restores the keyframe
   at or before the cursor and runs the plant live from there — see
   [SNAPSHOTS.md → Replay take-over](SNAPSHOTS.md#replay-take-over). Older files
   have no keyframes and replay as before.

```js
await window.loadReplayFile(file);          // JSON or CSV
window.replayPlayer.play();
window.replayPlayer.seek(2.5);
window.replayPlayer.exit();
```

## Scientific UI layout

All gauge widgets live under `src/scientific-ui/gauges/`. Import the panel and gauges from a single entry:

```js
import { ScientificUIManager, MagneticFieldGauge } from './scientific-ui/index';
```

`main.ts` lazy-loads `ScientificUIManager` (Ctrl+Shift+S toggle). The old root shims `scientific-ui.js` / `scientific-ui-utils.js` are deleted; import the package entry directly.

## Removed duplicates

- `integration.ts` (`SEGIntegrationManager`) and its LED/solar twin (`led-solar-integration.ts`, `led-solar-constants.ts`) — deleted. They wrote a physics uniform buffer every frame that no bind group read; the live solar bench is the catalog `solar` device.
- Visualizer direct DOM writes for battery/footer voltage — moved to operator panel via hub.
- Split gauge modules (`scientific-ui.js`, `scientific-ui-gauges.js`) — consolidated under `scientific-ui/`.

## WebGL2

WebGL2 steps `segOperator` and device physics, then `publishFrame`. With **START** pressed, RPM/V/I/P move the same as WebGPU.
