# ADR-0024: SEG rollers held by a computed magnetic force

- **Status:** Accepted
- **Date:** 2026-12
- **Issues:** #305, #306

## Context

The SEG's rollers were moved by a script. Their orbit came from one phase, their
spin from a no-slip ratio, and nothing in the model said why a roller of 100 to
210 kg should stay on its circle. The field model drew each roller as a point
dipole lying along the orbit and left the stator magnets out. In the C++ plant the
rollers sped themselves up (#306).

The bench should show the attraction between roller and ring, and what follows from
it: how fast the rollers can go before the magnets no longer hold them.

## Decision

1. **One set of magnets for everything.** `src/physics/seg-magnetics.ts` takes the
   magnet layer of every stator ring and roller from the layer table (`segLayers`)
   and the active layout. The force, the field volume, the field lines and the pole
   tints all use these bodies.
2. **Vertical magnetisation, one pole per ring.** Every magnet is magnetised evenly
   along the vertical axis. A roller is the other way up from its own ring. By
   default each ring is also the other way up from the next (`segPolarity`,
   `alternating` or `same`). This is a modelling choice: no source documents a
   pattern. North and south rollers alternating *within* one ring, as drawn before,
   would be pushed off an evenly magnetised ring every second time.
3. **The force is an integral, not a dipole formula.** The exact field of the ring
   (closed-form cylinders) is integrated over the roller's end faces, where its
   surface charge sits. A 3 mm gap is far too close for a point dipole.
4. **A table, not an integral, at run time.** `npm run codegen:seg-forces` fits, per
   preset, ring and polarity, one energy polynomial in outward and vertical offset,
   and writes it to `generated/seg-forces.{ts,h}`. Pull and lift are derivatives of
   the same energy, so the plant cannot gain energy by moving a roller around in the
   field. The generator refuses a fit worse than its limit, and
   `check:seg-forces` fails when the table is stale.
5. **The plant is the rotor plus three small motions per ring**
   (`src/physics/seg-roller-plant.ts`, `cpp/src/plant/seg_rotor.*`, the same steps in
   the same order): radial offset, vertical offset and spin. A stated support carries
   what magnetism cannot:
   - a **spacer track** fills the air gap and the rollers roll on it, because
     attraction alone cannot hold a gap;
   - a **cage** lets a roller move out by half the gap and no further;
   - a **thrust face** carries its weight.
6. **Past the release speed the rollers stay in the cage.** They are shown as
   "exceeds magnetic hold", not thrown out.
7. **Energy is accounted for.** Drive input = change of kinetic energy + pickup
   output + drag, rolling and slipping. The tests integrate the ledger against the
   stored energy, in both languages.

## Numbers

Layered magnets, 3 mm gap, `searl` preset; N per roller:

| | Inner | Middle | Outer |
|---|---|---|---|
| Pull of its own ring | 1200 | 1069 | 1125 |
| Pull of all rings, alternating | 2042 | 1757 | 1072 |
| Pull of all rings, all alike | 173 | 381 | 1194 |
| Release speed, alternating (the ring's own rpm) | 41 | 39 | 23 |
| Release speed, all alike | 12 | 18 | 25 |

All rings share one speed along the orbit, so the ring that lets go first is not the
one with the lowest rpm: it is the **inner** ring, at 41 rpm, 1.4 % of the gauge's
3000. The default drive settles at about 840 rpm, some twenty times faster, where the
load is 400 times the pull. The rollers are held only at the very start of a spin-up
and at the end of a coast-down.

The issue's reference case, solid NdFeB rings and rollers, gives 34.7 / 33.0 /
16.2 kN alternating and −3.4 / −0.3 / 18.1 kN all alike. The layer table leaves about
a fifth of the radius to the magnet, hence the smaller forces. It also changes the
"all alike" story: with solid magnets the inner rollers are pushed off, with layered
ones the inner hold drops to 8 %.

## Consequences

- `plantStateVersion` 3 covers both #306 and this. An older snapshot starts with its
  rollers where the saved speed has them: on the spacer, or against the cage.
- The preset now matters to the C++ plant: `setSegLayout`, `setSegPolarity`.
  Experiments that step the SEG pin both, so a result does not depend on the screen.
- The field volume of the SEG has one hollow cylinder per magnet instead of a dipole
  per roller. Beyond three roller sizes a cylinder is a multipole series (`farM`) at
  the price of a dipole, which keeps the pass at about twice its old cost. Its refresh
  is spread over twice as many frames, so no frame costs more than before: on a
  software GPU, one frame of the first version took long enough to lose the device.
- The vertical force centres a roller on its own ring. With alternating rings the
  neighbour's push slightly outweighs that at the inner ring. Either way it is tens
  of newtons, far below the roller's weight, which is why a thrust face is assumed.
- The operator's **Conversion Efficiency** gauge is a drawn curve (80 to 95 %) and
  contradicts the ledger, in which the pickup takes watts out of megawatts. It is now
  labelled ASSUMED. It also feeds the lab energy bus and the CSV, so replacing it is
  separate work.

## Not modelled

Iron, demagnetisation, eddy currents from the moving magnets (the drag law is
separate and assumed), the field of the other rollers, friction on the cage, and any
documented measurement: there is none to compare with. The friction, damping and cage
numbers (`segHold`) are assumed.

## Checking it

- `scripts/tests/seg-magnetics.test.mjs`: the force against magpylib's own field and
  force code (`scripts/reference/seg-forces.py`, a stored fixture) at 3, 5 and 10 mm,
  within 0.5 %; no tangential force on an even ring; a segmented ring cogs, and its
  work over a full turn is zero.
- `scripts/tests/seg-plant.test.mjs`: release at `√(F / (m·R))`, landing again on the
  way down, slipping, the energy ledger, and no energy gain with the drive off, on
  TypeScript, native C++ and the shipped WASM.
- `scripts/tests/seg-hold-panel.test.mjs`: what the panel and the arrows say.
