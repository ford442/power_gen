# ADR-0004: Multi-device energy network (visual → physical)

- **Status:** Accepted — Phase A (power accounting) shipped; Phase B (WASM bus) shipped; Phase C (iterative residual warning) shipped
- **Date:** 2026-07 (updated 2026-07-18)

## Context

Overview mode places SEG, Heron, Kelvin, solar, Peltier, MHD (and plugins) in one scene. Operators need a readable sense of **energy transfer** between apparatuses. A fully conservative multi-physics network is research-scale work; shipping zero coupling left overview feeling disconnected.

## Decision

1. **Ship visual energy pipes** (`EnergyPipe`): Bézier particle streams between device anchors, driven by source `energyLevel` and enable flags — overview-only, quality-gated.
2. **Single telemetry path** (`TelemetryHub`) so gauges/operator do not invent a second energy story.
3. **Evolve toward physical coupling** (shared power budget, losses) without blocking visualization: keep pipe config declarative (`from` / `to` / `maxWatts` / `speed`); plant ODEs remain per-device (JS and/or WASM).
4. Do not claim the pipes are a validated conservation law — document honesty in AGENTS device table and overview disclaimer.

## Implementation phases

| Phase | Scope | Status |
|-------|--------|--------|
| **A — Power accounting** | `EnergyNetwork` in `renderers/shared/energy-network.ts`; sum device power; clamp pipe flow by source budget when coupling enabled; TelemetryHub `powerInW` / `powerOutW` / `efficiency`; UI toggle (visual-only vs coupled) | **Done** |
| **B — WASM coupling** | Bus state in `sim_core`; bridge `setNetworkEdges([...])`, `getNetworkSummary()`; `EnergyNetwork` thin client when `?wasmPhysics=1` + coupling | **Done** |
| **C — Conservation checks** | Overview disclaimer residual W + efficiency; warning color when \|residual\| > threshold; CSV export fields | **Done** (simulated accounting — not ΣP conservation) |

### Phase A details

- **Default:** visual-only pipes (glow ∝ `energyLevel`, not watts).
- **Coupled mode:** `?energyCoupling=1` or debug-panel toggle / `localStorage seg-energy-coupling`.
- SEG source power uses `segOperator` / TelemetryHub `snap.seg.power` (W). Other devices use `energyLevel ×` nameplate estimate from `physics/constants.json` (`energyNetwork.deviceNameplateWatts`, `simulatedOrderOfMagnitude: true`) until calibrated.
- Pipe graph: `ENERGY_PIPE_EDGES`, generated from `physics/coupling.json`, shared by WebGPU and WebGL2.
- A nameplate may be **derived** rather than chosen. `pulse-coil`'s is `C·V²/(4τ)`, the peak power of the capacitor bank's exponential recharge (`physics/constants.json` `pulseCoil`). That makes it a ceiling on the bank's average draw, and `npm run test:coupling` fails if C, V or τ drift away from it.
- **WASM path:** when `?wasmPhysics=1` and coupling enabled, `sim_core` allocates edge watts; JS keeps pipe flow smoothing and telemetry publish.
- **Not metrology** without calibration — overview disclaimer + `docs/TELEMETRY.md`.

### Phase B details

- C++ `EnergyNetworkEdgeSpec` / `updateEnergyNetwork()` mirrors JS budget clamp (source power / total requested).
- Bridge: `segWasm.setNetworkEdges(edges)`, `updateEnergyNetwork({...})`, `getNetworkSummary()`. The per-frame update reaches C++ through a HEAPF32 scratch (`updateEnergyNetworkFromScratch`), not a `std::vector` binding — see cpp/README.md → WASM ABI.
- A throw from the WASM bus drops `EnergyNetwork` to the JS bus for the rest of the session, once; the reason is in `getRendererInfo().energyBus.fallbackReason`.
- Native smoke: `sim_core_test --mode energy-network` steps a 9-edge bus for ≥1 s without NaNs.
- Residual: `labBudgetW - totalAllocatedW` (unallocated simulated source watts, not a conservation law).

## Related

ADR-0011 adds a **field** bus (cross-device B) on a deliberately separate
switch, `?fieldCoupling=1`. The two are not merged: one toggle meaning "the lab
bus is live" would let a classroom that wanted coupled pipe watts silently also
get a coupled tesla, and the two buses assert different things about different
quantities.

[ADR-0023](./0023-home-mobility-transfer.md) moves real plant energy between **one**
pair, `home-solar` and `e-scooter`, on a shared clock and its own switch,
`?homeMobility=1`. It does not change this ADR: the pipes stay display accounting,
and nothing here feeds that link.

## Consequences

- **Positive:** Overview reads as a lab network; disabled devices damp pipes; coupled mode throttles glow when demand exceeds simulated source watts; LOD can thin pipe particles.
- **Negative:** Risk of users over-interpreting glow as measured watts; physical network needs careful units later.
- **Neutral:** WebGL2 uses simpler line strips — see `WEBGL2.md`.

## Related

- `src/renderers/shared/energy-network.ts`, `src/energy-pipe.ts`, `docs/TELEMETRY.md`, ADR-0002
