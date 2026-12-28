# Challenges

A challenge asks the learner to do something: set a bench so a goal is met,
saying first what they think will happen. Simulated, not metrology.

Open them with the **Challenges** button (Telemetry Export row),
`?challenge=<id>`, a `#lab2=` challenge link, or
`window.lab.openChallenges(id)`. The panel and the definitions are a lazy
chunk (`src/challenges/`; `check:entry-chunk` enforces it).

## Using one

1. Choose a challenge. The view switches to its bench.
2. Change only the settings it offers. They start at values that do not pass.
3. Type a guess for the quantity it asks about. A run does not start without one.
4. **Run on the bench** rides the session clock, so pause and slow motion apply
   and the pass conditions update as samples arrive. **Quick run** steps the
   same run headless, faster than real time.
5. The result card gives each missed condition, your guess against the measured
   value, and the score where there is one. **Open in analysis** plots the trace
   with your guess (dashed) and the measured value (solid).

Hints open one at a time. **Escape** closes the panel; while the analysis panel
is on top, Escape closes that first.

A live run takes at most one recorded sample per frame, as experiments do
(docs/EXPERIMENTS.md), so below about 30 frames per second it runs slower than
the clock. Quick run does not depend on the frame rate.

## Shipped

| id | Bench | Goal | Settings |
|---|---|---|---|
| `sled-current-limit` | `lorentz-sled` | 6 m/s with the current never above 12 A | supply voltage, B |
| `transformer-12v` | `transformer` + `transformer-doubler` circuit | 12 ± 0.4 V into 100 Ω, ripple ≤ 1 V | drive, capacitor size |
| `scooter-loop-charge` | `e-scooter` | average ≥ 9.5 km/h over the 60 s loop and finish with ≥ 59.93 % | cruising speed, extra generator |
| `drop-tube-half-metre` | `drop-tube` | terminal speed 0.50 ± 0.03 m/s | tube conductivity |
| `pulse-coil-throw` | `pulse-coil` | armature ≥ 60 mm, peak current ≤ 35 A | capacitor charge |
| `peltier-cold-budget` | `peltier` | cold plate ≤ 266 K with 10 W load on ≤ 30 W | drive current |

The transformer's secondary peaks near 8 V, so 12 V needs the doubler circuit
([`CIRCUIT.md`](./CIRCUIT.md)); that challenge needs `sim_core.wasm`.

## Adding one

A challenge is `src/challenges/<id>.challenge.json` plus a line in
`src/challenges/catalog.ts`. Types and validation: `src/challenges/define.ts`.

| Field | Meaning |
|---|---|
| `config` | LabConfig fields the run starts from: `mode`, optionally `circuit` |
| `controls` | what the learner may change: `knobs` (experiment knob ids, written together), a slider (`min` / `max` / `step`) or `choices`, and a `start` that must not pass |
| `fixed` | knob values held for the run |
| `duration`, `dt`, `record`, `recordFrom`, `hz` | the run; keep `hz` low, since a live run is one sample per frame at most |
| `pass` | `expect` blocks ([`EXPERIMENTS.md`](./EXPERIMENTS.md)), each with a `label`; all must pass |
| `hints` | shown one at a time |
| `predict` | the question, and the `key` / `of` it is measured by |
| `score` | optional: `key`, `of`, `better: higher \| lower` |

Each attempt is turned into an `ExperimentDef`, so the live and headless
runners judge it with the experiment code. Add a passing solution to
`scripts/tests/challenges.test.mjs` (`npm run test:challenges`): every
challenge must fail at its start values and pass with that solution, on the
JS and C++ plants.

## Progress, links and classrooms

- Solved challenges and best scores are kept in this browser
  (`challengesDone`, [`LAB_CONFIG.md`](./LAB_CONFIG.md)). There are no
  accounts and no server, and a link cannot set progress.
- **Copy challenge link** makes a `#lab2=` link carrying the challenge and its
  bench, not the learner's settings.
- Solving one sends a `lab:challenge` message to a teacher console and, under
  `?embed=1`, to an allowlisted parent ([`EMBED.md`](./EMBED.md)). It is
  self-reported by the student's own browser: a progress note, not proof.
