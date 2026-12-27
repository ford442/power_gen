# ADR-0023: Home ↔ scooter energy transfer (one pair, one clock)

- **Status:** Accepted
- **Date:** 2026-12

## Context

`home-solar` and `e-scooter` are the two benches with a real energy balance: PV +
grid = load + battery at every step on one, pack + deck + generator = road + heat
on the other. They shared nothing. The lab's other links could not join them:

- **Energy pipes** (ADR-0004) are display accounting. They clamp a glow by a
  nameplate budget and never touch a plant. ADR-0004 says so: do not claim the
  pipes are a conservation law.
- **The field and charge buses** (ADR-0011, ADR-0013) copy one estimated number
  into another plant. Nothing leaves the source.

A learner who asks "does my roof run my scooter?" needs the third thing: energy
that leaves one plant and arrives in the other, on a clock they share.

## Decision

Ship `MobilityNetwork` (`src/mobility/network.ts`), **off by default**, on its own
switch: `?homeMobility=1`, `localStorage seg-home-mobility`, or *Home and scooter*
in the operator panel. It goes past ADR-0004's "pipes are not metrology" **for this
one pair**, in one sense only: the simulated energy is conserved between the two
plants. It is still **simulated, not metrology**, and every surface says so.

1. **A fourth sibling flag.** It implies none of the other three and none implies
   it. The energy pipes, `physics/coupling.json` and `EnergyNetwork` are unchanged:
   there is no pipe between the pair, because a pipe would be a second, illustrative
   story about the same watts.
2. **Nothing illustrative feeds it.** The bus reads the two plants and their
   setpoints. It never reads `energyPipes`, a nameplate or another bench.

### The charger

| | |
|--|--|
| Constant current | 4 A into the pack |
| Constant voltage | 54.6 V at the terminals (13 s × 4.2 V) |
| Cut-off | 0.2 A |
| Efficiency, wall → pack | 0.9 |

The bus fixes the charger's output for a batch *before* either plant steps. The
scooter's pack takes `P`; the house load takes `P / 0.9`. The home bench then
balances its AC bus as it always has: PV first, then battery, and **the grid covers
any shortfall**. If the batch is long enough to overfill the pack, the current is
limited to the room left, so no energy is dropped at 100 %.

### One clock

`home-solar` runs a day in two minutes (720 ×). `e-scooter` ran in real time. Watts
exchanged between two clocks are not joules.

**Both plants integrate `scale × dt`, with the same `scale`, over the same
substeps.** The scale is

| State | Simulated seconds per lab second | On screen |
|-------|---|---|
| Parked (home or work) | 720 | the day is two minutes |
| Riding | 120 | a 10 km leg is about 13 s |

and it changes only **between** batches, never inside one. Because `scale` is common,
it cancels: `∫P dt` leaving the house equals `∫P dt` reaching the charger whatever the
values are, so 720 and 120 are choices about watching, not physics. Riding is slower
because a brake at 720 × is a single frame. The scooter substeps its own dynamics
inside each batch.

*Rejected:* scaling the **power** instead (a 200 W charger drawn as 144 kW for real
seconds) — it conserves the integral and breaks every CC/CV, inverter and wiring
limit in both models. *Rejected:* one fixed 720 × clock — regen events fall between
frames.

### One stepper

`LabSession` steps the pair through the bus; the renderers' own calls for those two
benches return early (`_busOwned`). A backend that culls one bench, or focuses the
other, cannot let the two drift apart. The pair runs in the overview and in either
bench's focus, and **pauses together** when an unrelated bench is in focus.
Pause, step and time-scale come from `session.clock` as for any plant.

### The commute

10 km each way over identical kilometres: flat, 3 % up, flat, 3 % down, a stop. The
hills cancel, so terrain gives a round trip nothing. Setpoints on the e-scooter bench
(speed, leave, return, *Charge from*) are ordinary catalog sliders, marked
`link: "homeMobility"` so they show only while linked. The scooter has no sun in the
garage; on the road and at work its deck sees the home bench's own sky.

### The ledger

Each plant adds up its own flows as it integrates them (`homeLedger*Kwh`,
`scooterLedger*Kwh`). The bus only reads them.

- **House:** PV → house / battery / grid / scooter; battery → house / scooter; grid →
  house / scooter.
- **Scooter:** charger, deck solar, extra generator, own pack → road and air / heat /
  back into the pack, plus regen. Regen is energy already counted once, coming back,
  so it is reported beside the balance and never added to what goes in.

**Which electrons went where** is a convention, not a measurement. One AC bus feeds
the house and the charger, so each source is split between them **in proportion to
what each is drawing**. The panel says this under the table.

"Unaccounted for" is a row, not a footnote: in − out − change in store, printed even
when it is zero.

### Tolerance

`scripts/tests/home-mobility.test.mjs` runs full days: home battery empty / half /
full × scooter empty / half / full × clear / overcast, at 10, 30 and 144 frames per
second, with a heavy house and with every extra generator.

| Balance | Stated | Why |
|---------|--------|-----|
| House AC bus and home battery | 1 × 10⁻⁹ kWh | algebraic per substep |
| Charger: wall × 0.9 = pack | 1 × 10⁻⁹ kWh | same number written to both plants |
| Scooter | 0.2 % of what went through it | the ride is integrated numerically: speed changes within a substep |

The worst scooter case measured is 0.12 % (full pack, overcast).

### State

The link's state is on the **plants**, not the bus, so everything that already
carries plant state carries it: rewind (docs/TIMELINE.md), snapshots, and the
telemetry CSV. A snapshot also switches the bus to match how it was saved. A
`#lab2=` link carries a short, clamped string (`homeMobilityState`, `hm1;…`),
rounded to 1 mWh; a snapshot is the exact copy.

The keys are declared under **`state.linkFields`** in `physics/devices.json`: the
same rows as `state.fields`, for state that only a TypeScript bus uses. They are left
out of `PLANT_STATE_LAYOUT_HASH`, because no C++ plant holds them and a layout-hash
change makes the shipped WASM refuse every snapshot. A row with a `cpp` path is
rejected there by codegen.

### The panel

*Energy flows* opens a modeless panel (lazy chunk) with **two** Sankeys, now (W) or
total (kWh), and the ledger tables, which are the text alternative. Two diagrams
because a clear day moves tens of kWh through the house and a 20 km commute takes
about 0.2: on one scale the scooter is a hairline. Each prints its own full-height value. Colour is the energy's
source, in the analysis palette.

### The challenge

*Commute 20 km using no grid energy*: one day from 06:00 under a fixed overcast sky,
home battery at 20 %, scooter at 90 %. Won when the scooter is home, has ridden
20 km, holds as much charge as it left with, and took at most 5 Wh from the grid and
no petrol. The plan as it stands loses: it plugs in at dusk, when the battery is
empty. Coming home while the sun is up, using less at home, or riding slowly under a
solar canopy wins.

## What this is not

- Not metrology, and not a sizing tool. The limits listed for both benches in
  docs/DEVICE_GALLERY.md still hold.
- Not a precedent for the rest of the lab. The other benches' watts are nameplate
  estimates; joining them this way would launder an illustration into a balance.
  Another pair needs two plants that each close their own books first.
- No vehicle-to-home. The transfer is one way.
- Not available to experiment files. `homeMobility: true` in an experiment is an
  error, because the offline bench steps one focus plant on its own clock.

## Consequences

- **Positive:** The first conserved transfer in the lab, with its error printed.
  Isolated benches are bit-identical to a lab that never loaded the bus (tested).
- **Negative:** A fourth switch to explain. While linked, the scooter bench is not
  real time, so its own ride loop is replaced by the commute.
- **Neutral:** The bus, panel and challenge are one lazy chunk (`src/mobility/`);
  the entry holds the switch only (`check:entry-chunk`). Both renderers get it
  through `LabSession`. No WGSL or C++ logic changed.

Tests: `npm run test:home-mobility`.
