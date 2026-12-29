# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/). Versions: SemVer, tags `v*`.
Production serves the newest stable `v*` tag (`docs/RELEASE.md`).

## [1.0.0] — unreleased (release candidate pending, #282)

First tagged release. Before this, production was `cc18a47` (`config/release.json`), which is the first rollback target.

### Features
- **Challenges** (`?challenge=<id>`): six goals to meet on a bench, each asking for a guess before the run, with hints, a result card, shareable links and progress kept in the browser. A teacher console and an embedding page are told when one is solved (`docs/CHALLENGES.md`).
- Guided tours for the home solar and e-scooter benches, so every bench has one.
- A `transformer-doubler` example circuit.
- Eighteen generator / physics benches: the core `seg`, `heron`, `kelvin`, `solar`, `peltier` and `mhd`, plus twelve Quanta benches. Fidelity varies by bench: SEG is the most detailed, and some benches are mostly illustrative (`docs/AGENTS.md`).
- WebGPU renderer (WGSL) with PBR, the IR view (`?thermal=1`), the MLS-MPM liquid for Heron and the MHD lattice-Boltzmann slice.
- Anti-aliased WebGPU rendering in every view: jittered TAA in focus at the `high` tier, FXAA in overview and at the lower tiers (`?taa=0`, `?fxaa=0`).
- Optional C++/WASM plant (`?wasmPhysics=1`), Circuit Lab (MNA solver), snapshots, experiments, the analysis panel and telemetry CSV export.
- Showroom / Lab / Twin modes, `#lab2=` share links and `.lab.json` drop.
- Digital twin over mock / Web Serial / Web Bluetooth / WebUSB, with EKF estimation and calibration (ADR-0019).
- Offline use through a service worker, plus a classroom embed.

- **Graphics settings** panel: quality (Auto / Low / High / Ultra), render scale, anti-aliasing, HDR, P3 and GPU preference, remembered across visits. `ultra` is new: a 4096² shadow map and more particles.
- **Run benchmark** in Graphics settings: times every bench at each quality tier, recommends one, and exports a JSON file that `npm run test:perf -- --write-floors <file>` turns into FPS floors (`docs/PERFORMANCE.md`).
- Auto-quality lowers the render resolution (to 0.6) before it drops effects.

- Each SEG ring shows its four layers (neodymium, dielectric, magnet, copper) in both renderers, and the Roschin–Godin layout shows one magnet body in copper foil. Hover a ring for its roller count, gap, orbit speed, and layer volumes and masses; the same list is under **SEG Layout**. Badges tell documented, assumed, computed and claimed values apart (`docs/SEG_GEOMETRY.md`).
- The SEG tour ends on "What this model is not", like the other bench tours.
- **Magnetic hold** for the SEG: the pull of the rings on each roller is computed from their magnet layers, and the rollers follow from it. They roll on an assumed spacer while the magnets hold them, slip when friction is not enough, and are kept in by a cage alone past the release speed (41 rpm at the inner ring). A panel under **SEG Layout** shows pull, needed force, margin and release speed per ring, where the drive power goes, and what is assumed; ring poles can be alternating or all alike (`?segPolarity=`), and force arrows can be drawn on one roller per ring (`?segForces=1`). See ADR-0024.

### Fixes
- With `?wasmPhysics=1` the SEG spins up and coasts down exactly as it does without it. The C++ plant sped its rollers up on its own, without drive, and only a fifth of the TypeScript plant's speed reached the picture. Both now step one shared law.
- The SEG's field lines include the stator magnets, and its pole tints show one pole per end face and one orientation per ring. Both used to come from rollers alternating north and south along each ring, which an evenly magnetised ring would throw off.
- The SEG's Conversion Efficiency gauge is labelled ASSUMED instead of SIM: it is a drawn curve, not a balance of power in and out.
- The SEG shows its three concentric stator rings with 10, 25 and 35 upright rollers around them, in both renderers. WebGPU shrank every part of the bench to a roller's size, and WebGL2 drew rings and rollers at fixed sizes of its own. Shaft, plates, frame, cage and CAD housing are at full size too, the top plate is an open rim, and the camera looks down on the rings.
- The SEG glossary, tour and labels no longer call the stators copper windings, or neodymium metal NdFeB. The SEG's spin-up inertia uses the same layer table as the picture, so it spins up about 5 % faster.
- Metal parts on WebGPU are no longer nearly black, and the CAD props of every bench are drawn right side out.
- A display capped at 30 fps (Energy Saver, Low Power Mode, projectors) keeps full quality instead of falling to the `critical` tier within 8 s.
- WebGPU no longer clips what is between 0.1 and 0.2 units from the camera: the projection now writes WebGPU's 0..1 clip depth.
- Clicking the SEG housing or placing the field probe follows the pointer. The pick ray used to be the same for every pixel.

### Browser support
- **WebGPU is required** for the default page: current Chrome or Edge, and Safari / Firefox where WebGPU is enabled. Without it a card offers WebGL2.
- **WebGL2 is opt-in** (`?renderer=webgl2`). It has fewer features (`docs/WEBGL2.md`).

### Simulated, not metrology
Every number is the output of a model. Nothing the app shows is a measurement of a real device, and none of it is evidence that a device works or produces over-unity output. For the SEG, self-running, over-unity output, cooling and weight loss are claims without independent verification, and none is simulated.

### Known limitations
- Firmware (`firmware/seg-driver/`) is experimental. On-board ESP32 BLE (`SEG_BLE=1`) has not been compile-checked or tested on a real board (its README).
- Physical fidelity differs from bench to bench. Only Peltier, pulse-coil and drop-tube have a thermal model in the IR view.
- Returning visitors move to a new version only after they click **Reload** on the update prompt or close every tab, and that applies to rollbacks too (`docs/RELEASE.md`).
- Image baselines are SwiftShader frames and only report, they do not gate.
