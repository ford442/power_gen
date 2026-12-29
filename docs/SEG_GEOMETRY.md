# SEG geometry and roller motion

What the SEG bench draws, where each number comes from, and which parts are
modelling choices. Code: `src/seg-layout.ts` (rings and rollers),
`src/seg-kinematics.ts` (motion), `src/seg-coil-layout.ts` (coil ring and
pickup). Tests: `scripts/tests/seg-motion.test.mjs`,
`seg-phase-session.test.mjs`, `seg-rings.test.mjs`, and
`gpu/golden-rollers.test.mjs` for the WGSL pass.

## Rings and rollers

A preset gives the roller count of each ring, the air gap `g`, the shaft
radius and the outer orbit radius. Everything else is derived, working
outward from the shaft, with one unknown — the stator's square side `h_s` —
solved so the outer orbit lands on the preset's radius:

```
R_i = (R_{i-1} + r_{i-1} + h_s + 1.5 g) / (1 − sin(π/N_i))     orbit radius
r_i = R_i · sin(π/N_i) − g/2                                    roller radius
```

Neighbouring rollers are separated by the **chord** between their centres,
`2R·sin(π/N)`, so the roller diameter is `d = 2R·sin(π/N) − g`. (The arc
length `2πR/N` is longer than the chord; sizing from it made the ten inner
Searl rollers 2.4 mm too wide, so they cut into each other.)

Derived sizes (full quality; scene units = metres × `worldScale`):

| Preset | Ring | N | Orbit R | Roller r | Roller height | R / r | Stator (inner – outer) |
|---|---|---|---|---|---|---|---|
| `searl` (×2.0, `h_s` 207.9 mm, gap 3 mm) | inner | 10 | 524.5 mm | 160.6 mm | 369.3 mm | 3.27 | 150.0 – 360.9 mm |
| | middle | 25 | 1026.0 mm | 127.1 mm | 292.3 mm | 8.07 | 688.0 – 895.9 mm |
| | outer | 35 | 1500.0 mm | 133.0 mm | 305.8 mm | 11.28 | 1156.1 – 1364.0 mm |
| `roschin` (×4.0, `h_s` 269.1 mm, gap 1 mm) | — | 12 | 500.0 mm | 128.9 mm | 296.5 mm | 3.88 | 100.0 – 370.1 mm |
| `legacy` (×1.0, `h_s` 148.2 mm, gap 50 mm) | inner | 8 | 1657.4 mm | 609.3 mm | 4264.9 mm | 2.72 | 800.0 – 998.2 mm |
| | middle | 12 | 3359.4 mm | 844.5 mm | 5911.3 mm | 3.98 | 2316.7 – 2464.9 mm |
| | outer | 16 | 5500.0 mm | 1048.0 mm | 7336.0 mm | 5.25 | 4253.8 – 4402.0 mm |

Lower quality tiers draw fewer rollers on the same orbits at the same size.

## Roller motion

Every roller position in the app is a function of **one number**, the SEG
phase, which the session integrates on the simulation clock
(`LabSession.stepPlants`):

```
phase += 0.5 · segOmega · dt                    segOmega = the plant's normalised ω
ring orbit angle   φ_i = phase · ring.speed
roller k angle     a   = 2π·k/N + 0.22·i + φ_i          x = R·cos a, z = R·sin a
roller spin        θ   = a · R/r        quaternion (0, −sin θ/2, 0, cos θ/2)
```

- Nothing multiplies elapsed time by a speed. That form made every roller
  jump whenever the drive changed, and a per-roller ±4 % speed wobble applied
  the same way let neighbours drift until about half of them overlapped after
  ten seconds. A ring's rollers now share one angle, so their spacing is fixed.
- The phase is plant state (`segPhase`, a TS-only `linkFields` row in
  `physics/devices.json`): pause and slow motion hold or slow it, rewind and
  snapshots restore it, a stopped SEG does not creep, and a reset leaves the
  rollers where they stand.
- The roller mesh (`seg-roller-compute.wgsl` on WebGPU, `buildAllRollerInstances`
  on WebGL2), the plan view, the field sources and the coil pickup all read it
  through `seg-kinematics.ts`. The GPU gets each ring's angles already wrapped
  to [0, 2π), so f32 stays exact however long the session runs.
- With a rig connected and mirrored (or in closed loop) the views draw the
  rig's own rotor angle instead (`displaySegPhase`).

Rollers stand **upright**: the spin axis is the vertical. Increasing orbit
angle runs x → z, which in this scene is a rotation about −Y, hence the sign
in the quaternion.

### No-slip is a modelling choice

The spin rate `ω_spin = Ω_orbit · R/r` is what a roller of radius `r` does when
it rolls without slipping round the outside of a fixed ring of radius `R − r`.
The SEG is described as running with an **air gap** between rollers and
stator: there is no contact, so nothing in the described device would enforce
this ratio, and the published accounts do not give a measured one. The bench
uses no-slip because it is the one ratio that follows from the drawn geometry
alone and it makes the surfaces move together where they face each other. It
is not a claim about the real device. The same goes for `ring.speed`
(inner ring fastest, equal tangential speed on every ring).

To make the spin visible, both renderers shade a roller in its own mesh
frame: two north and two south quadrants on the barrel, eight raised magnet
strips and a pole wedge on each end cap turn with it.

## Coil ring

Pickup coils (24) and the drive electromagnets stand outside the outer
rollers and inside the safety cage (`cage radius = 1.15 × envelope`):

```
envelope = outer orbit + outer roller radius
pickup   = envelope + clearance + half the pickup coil's depth
magnet   = pickup's outer face + clearance + half the electromagnet's depth
```

The clearance and both coil depths are shares of the room between the
envelope and the cage, so every preset fits:

| Preset | Envelope | Pickup ring | Electromagnet ring | Cage |
|---|---|---|---|---|
| `searl` | 3.266 | 3.374 | 3.589 | 3.756 |
| `roschin` | 2.516 | 2.599 | 2.765 | 2.893 |
| `legacy` | 6.548 | 6.764 | 7.196 | 7.530 |

(scene units). The electromagnets commutate on the roller phase.

**Pickup energy.** Each coil reads its nearest roller, out of every roller in
the layout: `(1 − d / falloff) × v`, where `d` is the centre distance,
`falloff` is twice the closest approach of an outer roller, and `v` is that
roller's tangential speed (1 = inner ring at `segOmega` 1). With the coils
outside the device the nearest roller is always on the outer ring. A stopped
SEG induces nothing. This is a display quantity (coil glow, corona, the energy
level), not a measured EMF.
