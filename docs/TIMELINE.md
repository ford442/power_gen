# Pause, rewind and branch

Both renderers run on one clock and one timeline. Everything here is
**simulated, not metrology**.

## Transport bar

Under the 3-D view, on WebGPU and WebGL2.

| Control | Key | What it does |
|---------|-----|--------------|
| Play / Pause | `Space` | Freeze or run the lab. While rewound, Play runs on from the moment shown |
| Step | `.` | One 1/60 s step (pauses first). While rewound, one recorded frame forward |
| Slow motion (0.1×, 0.25×, 0.5×, 1×) | `[` slower, `]` faster | Scales lab time |
| Scrubber | arrow keys when focused | Rewind, up to 300 s |
| Resume from here | | Branch: run on from the moment shown |
| Back to latest | | Return to the newest moment |
| Compare | | Open the replaced run and the new one in the analysis panel |

`Space` is left alone when a button, slider, checkbox, list, link or dialog has
the focus, so it still presses that control. `.`, `[` and `]` are left alone
while typing (`src/timeline/transport-keys.ts`).

The camera keeps moving while paused. The **Time Dilation** slider is separate:
it sets how much plant time one lab second covers, and slow motion scales the
lab seconds themselves.

## The clock (`src/session/session-clock.ts`)

Each renderer passes the wall-clock frame delta to `session.clock.frame()` and
uses the returned **lab** delta for everything simulated: plant, particles,
shader time, liquids, energy pipes and the telemetry clock. It is 0 while
paused. The camera and the frame-cost profiler keep the wall delta.

`setFixedStep(1/60)` makes every running frame advance the same lab time,
whatever it took; the benchmark uses it (docs/PERFORMANCE.md).

A live experiment counts plant substeps, so pausing, stepping or slowing it
down does not change what it records.

## What is recorded (`src/timeline/history.ts`)

A ring buffer of about one-second segments: a keyframe (every JS plant's state
vector, the operator, the C++ focus plant's vector) followed by a log of each
frame: which plants stepped over which substeps, and whatever else changed
(knobs, coupling writes, the C++ or circuit plant's output). It holds 300 s or
45 000 frames, whichever ends first.

A rewind loads the nearest keyframe and re-runs the logged steps, so a recorded
frame comes back **bit-identical**. Running on from it with the same frame times
and knobs reproduces the original run bit-identically
(`npm run test:timeline`).

Not recorded, so not rewound: the camera and view, the Time Dilation slider,
the field, charge and home ↔ scooter switches (their effect on the plants is
recorded, the kWh ledger included), particle and liquid drawing, and audio.

## Branch

Rewinding only shows the past; nothing is dropped until you run on from there.
Then the later frames are discarded and their trace stays in the analysis panel
as the ghost: **before branch N** overlaid on **branch N**, on one time axis in
seconds from the branch point. The trace holds the focused bench's catalog
telemetry at 10 Hz.

**Back to latest** drops any knob turned while rewound.

## Limits

| Case | Behaviour |
|------|-----------|
| Hardware twin connected (any mode) | Rewind is off: a rig cannot go back. Connecting while rewound returns to the latest state. **Pause** tells the rig to coast (a running calibration and manual mode carry on), and the paused plant takes no sensor readings |
| Live experiment running | Rewind is off until it ends. Pause, step and slow motion work |
| Telemetry file replay | The transport bar is hidden and the record is cleared |
| Circuit Lab netlist loaded | While rewound, its bench shows the logged values. The solver cannot be rewound, so a branch **restarts the circuit from its initial conditions** and says so |
| Liquids and particles (Heron MPM, Kelvin drops, MHD slice) | Not recorded. They hold while paused and, after a rewind, carry on from where they were and settle to the restored plant |
| C++ plant (`?wasmPhysics=1`) | A branch re-steps the main-thread `sim_core` from the keyframe's vector and hands it to the plant worker. With the worker, a resumed run can differ from the original by up to one batch (its one-frame latency) |
| Recorder error | The timeline detaches itself, reports the error and the lab runs on |

## Loading

`src/timeline/` is a lazy chunk that `main.ts` imports after boot
(`check:entry-chunk` enforces it). Recording starts when it arrives.
`window.labTimeline` is the instance, for tests and the console.

## Tests: `npm run test:timeline`

`timeline.test.mjs` (JS plants, every bench): past frames bit-identical, resume
reproduces the original, a changed knob diverges with the ghost run stored,
pause and step, a paused experiment records the same samples, rewind refused
during an experiment or with a mock rig, a failing recorder stops quietly.
`timeline-wasm.test.mjs`: the C++ plant's full vector after a branch for SEG,
Heron, Kelvin and Peltier.
