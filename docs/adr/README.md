# Architecture Decision Records

Lightweight ADRs for the SEG WebGPU Visualizer. Each file is a short record of a durable choice and its consequences.

| ID | Title |
|----|--------|
| [0001](./0001-dual-renderer.md) | Dual renderer: WebGPU primary, WebGL2 opt-in (no auto-fallback) |
| [0002](./0002-wasm-rk4-plant.md) | Optional C++/WASM RK4 plant beside GPU particles |
| [0003](./0003-no-threejs.md) | Custom WebGPU/WebGL2 stack, no Three.js |
| [0004](./0004-energy-network.md) | Multi-device energy network (visual pipes → physical coupling) |
| [0005](./0005-showroom-lab-twin-epic.md) | Showroom / Lab / Twin epic (north star) |
| [0006](./0006-wolfram-mcp-demotion.md) | Wolfram MCP is optional/experimental, not a source of truth |
| [0007](./0007-gpu-chores-exclusive-session.md) | gpu-chores exclusive session (no third GPU device) |
| [0008](./0008-device-catalog.md) | Device identity catalog (`shaderMode` vs `wasmMode`) |
| [0009](./0009-lab-session-host.md) | LabSession host: one plant, two GPU backends |
| [0010](./0010-fdtd-slice.md) | 2D FDTD wave slice (not FEM) |
| [0011](./0011-field-coupling.md) | Lab field coupling (optional cross-device B) |
| [0012](./0012-fdtd-materials.md) | FDTD material cells (μ_r / σ), still 2D, still not FEM |
| [0013](./0013-charge-coupling.md) | Lab charge coupling (optional VdG → Kelvin seed) |
| [0014](./0014-linear-hdr-colour.md) | Linear-HDR colour pipeline (float scene, `-srgb` composite, `?color=legacy`) |
| [0015](./0015-plant-snapshots.md) | Plant snapshots from the device catalog (`state` blocks, layout hash, bit-identical restore) |
| [0016](./0016-node-test-and-eslint.md) | `node:test` as the one test runner; staged `validate`; ESLint in its own TS 6 toolchain |
| [0017](./0017-field-volume.md) | 3-D magnetostatic field volume from catalog sources (exact kernels, one volume for lines / slice / iso / particles, CPU probe) |
| [0018](./0018-circuit-lab.md) | Circuit Lab: MNA solver in sim_core (no TS mirror), catalog bench ports, solved energy edges |
| [0019](./0019-calibrated-twin.md) | Calibrated digital twin: AD Jacobians, EKF estimate mode, output-error sysid with a HAC covariance, shareable `twinProfile`, protocol v3 timestamps |
| [0020](./0020-webgpu-under-test.md) | WebGPU under test: Dawn-in-Node pipeline + compute goldens (test-only), headed SwiftShader e2e, report-only image baselines, one toolchain pin file |
| [0021](./0021-resolved-thermal-models.md) | Resolved thermal models: the Peltier bench as a current-driven cooler with a 1-D finite-volume leg on `ros23`, keyed array state, `plantStateVersion` migrations |
| [0022](./0022-gpu-liquid-mls-mpm.md) | GPU liquid: an MLS-MPM solver in WebGPU compute — SI units, per-particle volume ratio, budget-sized fixed-point `atomic<i32>` scatter with carried-remainder rounding, a CPU twin for tests |
| [0023](./0023-home-mobility-transfer.md) | Home ↔ scooter energy transfer: one clock and one stepper for the pair, a CC/CV charger on the house bus, a conserved ledger in plant state (goes past ADR-0004 for this bus only); amended: one hub, N members with a signed `acPort` |
| [0024](./0024-seg-magnetic-hold.md) | SEG rollers held by a computed magnetic force: vertical magnets from the layer table, a generated energy table, radial / vertical / spin motion with a stated support, release speed, an energy ledger |

Status values: **Accepted** · **Superseded** · **Proposed**
