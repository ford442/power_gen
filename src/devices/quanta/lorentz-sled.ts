/**
 * Lorentz rail sled — Quanta classroom rail-motor demo. Pairs with MHD
 * (both are `F = I ℓ × B` on a conductor carrying current across a
 * transverse field; MHD runs it as a generator, this runs it as a motor).
 *
 * **Educational Lorentz-force model, not a railgun design tool.** There is
 * no projectile, no muzzle energy, no ballistics: the sled is a sliding
 * armature on a low-voltage bench track, and every reported quantity is a
 * lumped-circuit / rigid-body number.
 *
 * Lumped model — a series R–L drive loop closed through the armature:
 *
 *   L dI/dt = V_drive(drive) − I·R − B·ℓ·v        (back-EMF B·ℓ·v)
 *   m dv/dt = I·ℓ·B − μ·m·g·tanh(v/v_eps) − b·v   (Lorentz force vs friction)
 *   dx/dt   = v                                    (reported modulo rail length)
 *
 * Neither branch uses explicit Euler. τ = L/R ≈ 100 µs is far shorter than a
 * render substep, so the current branch is advanced with its analytic
 * (exponential) solution, and the velocity update takes both linear-in-v
 * terms — viscous drag and the back-EMF reaction (Bℓ)²/R — implicitly. Both
 * are then stable at any substep length, including a long dropped frame.
 *
 * Coulomb friction is regularised with `tanh(v/v_eps)` so the sign flip at
 * v = 0 does not chatter; there is no static-friction latch, so the sled
 * creeps rather than sticking at very small force. Position wraps at the
 * rail length — the ODE state is continuous, only the *reported* position
 * folds back so the classroom track reads as a loop.
 *
 * B is a local bench parameter by default (a slider in the device panel), the
 * same isolated-classroom choice `hall` makes. Under `?fieldCoupling=1` the
 * `FieldNetwork` overwrites `lorentzFieldT` each frame with `mhd`'s channel
 * field estimate, clamped to `LORENTZ.fieldTMax`, and the slider's own value is
 * parked in `lorentzFieldLocalT` so turning coupling back off restores it
 * verbatim. The coupled number is one simulated estimate feeding another — not
 * Maxwell, not metrology (ADR-0011, docs/DEVICE_GALLERY.md).
 *
 * Shader/wasm indices: physics/devices.json (codegen) — do not hardcode.
 *
 * References: undergraduate Lorentz-force / rail-motor treatments
 * (Griffiths ch. 5; Halliday–Resnick–Walker "rod on rails").
 */

import { PHYSICAL_CONSTANTS, LORENTZ_SLED } from '../../../generated/physics-constants';
import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { catalogIdentity } from '../../../generated/device-catalog';

const G = PHYSICAL_CONSTANTS.G;

/**
 * Classroom-scale rail-sled bench parameters — the single set shared with
 * `LorentzState` in cpp/src/plant/lorentz_plant.h. Generated from
 * physics/constants.json (`lorentzSled` block) into `LORENTZ_SLED` (TS) and
 * `power_gen::LorentzSledConstants` (C++). Do not re-literal SI numbers
 * here; edit the JSON and rerun `npm run codegen:constants`.
 *
 * `vMaxMps` / `iMaxA` are display normalisers (also used by the
 * WGSL/particle uniform packers), carried in the same block so the
 * renderer and the plant cannot drift apart either.
 */
export const LORENTZ = LORENTZ_SLED;
export { LORENTZ_SLED };

/**
 * Clamp + apply the bench field slider (T). Mirrors setLorentzFieldT in the C++
 * plant. Always records the local setpoint; only writes the live `lorentzFieldT`
 * when nothing is coupling it, so a slider move under `?fieldCoupling=1` is
 * remembered for when coupling is switched back off rather than fighting the
 * `FieldNetwork` for a frame.
 */
export function setLorentzFieldT(
  state: Partial<DevicePhysicsState> | null | undefined,
  fieldT: number,
  opts: { coupled?: boolean } = {}
): void {
  if (!state) return;
  const t = Number.isFinite(fieldT) ? fieldT : LORENTZ.fieldTDefault;
  const clamped = Math.max(0, Math.min(LORENTZ.fieldTMax, t));
  state.lorentzFieldLocalT = clamped;
  if (!opts.coupled) state.lorentzFieldT = clamped;
}

/**
 * One substep of the rail-sled plant. Mirrors `_stepLorentz` in
 * `cpp/src/plant/lorentz_plant.cpp` term for term.
 *
 * @param drive 0..1 from the speed slider (scales the bench supply voltage)
 */
export const stepLorentzSledPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const d = Math.max(0, Math.min(1, drive));
  const B = state.lorentzFieldT ?? LORENTZ.fieldTDefault;
  const bl = B * LORENTZ.railGapM;

  let i = state.lorentzCurrentA ?? 0;
  let v = state.lorentzSledVms ?? 0;
  let x = state.lorentzPositionM ?? 0;

  const vSupply = d * LORENTZ.supplyVMax;

  // Velocity first, with every term that is linear in v taken implicitly:
  // viscous drag *and* the back-EMF reaction ((Bℓ)²/R, the current's own
  // response to the sled speeding up). τ = L/R ≈ 100 µs is far shorter than a
  // render substep, so within one step the current tracks (V − Bℓv)/R and that
  // reaction behaves as extra linear damping. Backward Euler on those terms is
  // unconditionally stable; explicit Euler blows up on a long frame.
  const coulomb = LORENTZ.frictionMu * LORENTZ.sledMassKg * G * Math.tanh(v / LORENTZ.vEpsMps);
  const accel = ((vSupply * bl) / LORENTZ.circuitROhm - coulomb) / LORENTZ.sledMassKg;
  const damping = ((bl * bl) / LORENTZ.circuitROhm + LORENTZ.viscousDampingNsm) / LORENTZ.sledMassKg;
  v = (v + accel * dt) / (1 + damping * dt);

  // Analytic R–L relaxation toward the steady current at the new speed —
  // exact for constant V and v, and stable at any dt.
  const iSteady = (vSupply - bl * v) / LORENTZ.circuitROhm;
  const decay = Math.exp(-(dt * LORENTZ.circuitROhm) / LORENTZ.circuitLH);
  i = iSteady + (i - iSteady) * decay;
  const forceN = i * bl;

  x += v * dt;
  // Reported position wraps; the ODE state (i, v) stays continuous.
  const L = LORENTZ.railLengthM;
  x = ((x % L) + L) % L;

  state.lorentzCurrentA = i;
  state.lorentzSledVms = v;
  state.lorentzPositionM = x;
  state.lorentzForceN = forceN;
  state.lorentzFieldT = B;
  state.energyLevel = Math.max(0, Math.min(1, Math.abs(v) / LORENTZ.vMaxMps));
};

export function createLorentzSledPhysicsState(): Partial<DevicePhysicsState> {
  return {
    lorentzCurrentA: 0,
    lorentzSledVms: 0,
    lorentzPositionM: 0,
    lorentzForceN: 0,
    lorentzFieldT: LORENTZ.fieldTDefault,
    lorentzFieldLocalT: LORENTZ.fieldTDefault,
    energyLevel: 0
  };
}

export const LORENTZ_REFERENCES = [
  {
    title: 'Introduction to Electrodynamics, ch. 5 (magnetic forces on currents)',
    authors: 'D. J. Griffiths',
    year: 2017,
    note: 'F = I ∫ dl × B for a straight conductor in a uniform transverse field'
  },
  {
    title: 'Fundamentals of Physics — conducting rod sliding on rails',
    authors: 'D. Halliday, R. Resnick, J. Walker',
    year: 2013,
    note: 'The standard rail-motor / motional-EMF worked problem this plant lumps'
  }
];

const lorentzComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance, ctx) => {
  const e = instance.physicsState?.energyLevel ?? instance.energyLevel;
  return Math.min(1.0, e * 0.7 + ctx.speedNorm * 0.3);
};

export const lorentzSledPlugin: DevicePlugin = {
  ...catalogIdentity('lorentz-sled'),
  description: 'Quanta Magnetics — Lorentz Rail Sled: a sliding armature bridges two rails in a transverse B field, so the drive current pushes it with F = I ℓ × B against friction and its own back-EMF. Set the bench field with the B slider; watch sled speed, armature current, force, and position. Educational Lorentz-force model — a low-voltage bench rail motor, not a railgun design tool. JS fallback mirrors the C++ plant; `?wasmPhysics=1` uses the C++ ODE.',
  controlsPanelId: 'lorentz-sled-controls',
  particleUniforms: (s) => [
    Math.min(1, Math.abs(s.lorentzCurrentA ?? 0) / LORENTZ.iMaxA),
    ((((s.lorentzPositionM ?? 0) % LORENTZ.railLengthM) + LORENTZ.railLengthM) % LORENTZ.railLengthM) / LORENTZ.railLengthM,
    Math.min(1, (s.lorentzFieldT ?? 0) / LORENTZ.fieldTMax),
    0
  ],
  loadDraw: () => import('./lorentz-sled-draw'),
  needsPhysicsState: true,
  wasmSkipsJsPhysics: true,
  defaults: {
    particleCount: 3400,
    color: [0.85, 0.55, 0.25],
    cameraOffset: [0, 8, 26]
  },
  references: LORENTZ_REFERENCES,
  telemetrySchema: {
    lorentzSledVms: { label: 'Sled speed', unit: 'm/s', source: 'sim' },
    lorentzCurrentA: { label: 'Armature current', unit: 'A', source: 'sim' },
    lorentzFieldT: { label: 'Field B', unit: 'T', source: 'sim' },
    lorentzForceN: { label: 'Lorentz force', unit: 'N', source: 'sim' },
    lorentzPositionM: { label: 'Position along rails', unit: 'm', source: 'sim' }
  },
  createPhysicsState: createLorentzSledPhysicsState,
  stepPhysics: stepLorentzSledPhysics,
  computeRawEnergy: lorentzComputeRawEnergy,
  wantsThermalHaze: false
};
