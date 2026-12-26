/**
 * Thomson jumping ring — Quanta classroom bench for **Lenz's law as motion**.
 *
 * This is the one device in the lab where the induced current does something
 * you can watch from across the room: an aluminium ring dropped over an AC
 * pole is thrown off it. `hall` shows V_H, `homopolar` shows a Faraday-disc
 * EMF, `transformer` shows mutual inductance as coupled L–M, `pulse-coil`
 * shows an R–L discharge — none of them move a conductor because of the
 * current they induced in it.
 *
 * **Educational Thomson-ring model, not an induction furnace and not a
 * launcher.** There is no projectile. There is also **no thermal state at
 * all**: a real ring heats (and a shorted one can glow or melt), and this
 * model does not represent that in any way — σ is constant, nothing warms up.
 *
 * Lumped model — an AC primary and the ring as a shorted single turn, coupled
 * by a mutual inductance that falls as the ring rises:
 *
 *   k(h)  = k0 · exp(−h / λ)
 *   M(h)  = k(h) · √(Lp·Lr)          dM/dh = −M(h) / λ
 *
 *   Vp = Lp dIp/dt + M dIr/dt + (dM/dh)·v·Ir + Rp·Ip
 *   0  = Lr dIr/dt + M dIp/dt + (dM/dh)·v·Ip + Rr·Ir    (ring is shorted)
 *   m dv/dt = Ip·Ir·(dM/dh) − m·g − b·v                 (coenergy gradient)
 *   dh/dt   = v
 *
 * The motional EMF and the force are the *same* dM/dh, so the model is
 * energy-consistent and Lenz is a result rather than a sign convention: the
 * ring current comes out opposing the primary, so Ip·Ir is negative on
 * average, dM/dh is negative, and the force is up.
 *
 * Because the coupling decays with height, so does the lift. The ring does not
 * fly away — it settles where the cycle-averaged force equals its weight, and
 * that balance is the thing the tour points at. `poleHeightM` is a rigid stop
 * at the top of the pole; h = 0 is the core shoulder it rests on.
 *
 * The primary runs at the lab mains frequency `TRANSFORMER.fHz` rather than a
 * frequency literal of its own, so the two AC benches cannot drift apart.
 *
 * Integrated with RK4 over adaptive substeps, mirroring
 * `cpp/src/plant/thomson_plant.cpp` term for term — the JS↔native golden
 * (`npm run test:golden`) holds the two plants together.
 *
 * Shader/wasm indices: physics/devices.json (codegen) — do not hardcode.
 *
 * References: Thomson (1887) "jumping ring"; Elliott's and Hall's standard
 * lumped-circuit treatments of the demonstration.
 */

import { PHYSICAL_CONSTANTS, JUMPING_RING, TRANSFORMER } from '../../../generated/physics-constants';
import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { catalogIdentity } from '../../../generated/device-catalog';
import { JumpingRingState, PLANT_ODE } from '../../../generated/plant-ode';
import {
  addStats,
  advanceAdaptive,
  eulerFixed,
  integratorFor,
  isAdaptive,
  odeStats,
  rk4Fixed,
  toleranceOf,
  type OdePlant,
  type StepperState
} from '../../renderers/shared/integrate';

const G = PHYSICAL_CONSTANTS.G;

/**
 * Classroom Thomson-ring bench parameters — the single set shared with
 * `ThomsonState` in cpp/src/plant/thomson_plant.h. Generated from
 * physics/constants.json (`jumpingRing` block) into `JUMPING_RING` (TS) and
 * `power_gen::JumpingRingConstants` (C++). Do not re-literal SI numbers here;
 * edit the JSON and rerun `npm run codegen:constants`.
 *
 * `iPrimaryMaxA` / `iRingMaxA` / `heightRefM` are display normalisers (also
 * used by the WGSL/particle uniform packers), carried in the same block so the
 * renderer and the plant cannot drift apart either.
 */
export const RING = JUMPING_RING;
export { JUMPING_RING };

/** Substep target and cap — the same values the C++ plant uses. */
const H_TARGET_S = 5.0e-5;
const SUB_MAX = 800;
/** Browser first frames can deliver dt ≫ 1/60; clamp like the C++ plant. */
const DT_CLAMP_S = 0.05;
/**
 * D = Lp·Lr − M² is ~1.5e-9 H² for a ring this small, so the transformer's
 * 1e-8 floor would swamp it. Guard only against an actual degenerate k.
 */
const D_MIN = 1e-13;

export const TWO_PI = 2 * Math.PI;

/** k(h) = k0·exp(−h/λ) — the coupling the whole demo turns on. */
export function ringCouplingAt(heightM: number): number {
  return RING.couplingK0 * Math.exp(-heightM / RING.couplingLambdaM);
}

/** What one advance holds: the drive phase at t = 0 and its amplitude. */
interface RingInput {
  phase0: number;
  omega: number;
  vPeakDrive: number;
}

const RING_ODE = PLANT_ODE['jumping-ring'];
const RING_TOL = toleranceOf(RING_ODE);
const S = JumpingRingState;
const RING_LP_LR = RING.primaryLH * RING.ringLH;
const RING_SQRT_LP_LR = Math.sqrt(RING_LP_LR > 1e-24 ? RING_LP_LR : 1e-24);
const RING_INV_LAMBDA = 1 / RING.couplingLambdaM;

/**
 * The ring as an {@link OdePlant}: x = [Ip, Ir, v, h] (generated
 * `JumpingRingState` order). Mirrors `ThomsonPlant` in
 * cpp/src/plant/thomson_plant.cpp term for term.
 */
export const JUMPING_RING_PLANT: OdePlant<RingInput> = {
  stateSize: RING_ODE.state.length,
  derivs(t, x, u, dx) {
    const r = RING;
    const ips = x[S.primaryIA], irs = x[S.ringCurrentA], vels = x[S.velocityMps], hs = x[S.heightM];
    const vps = u.vPeakDrive * Math.sin(u.phase0 + u.omega * t);
    const k = r.couplingK0 * Math.exp(-hs * RING_INV_LAMBDA);
    const M = k * RING_SQRT_LP_LR;
    const dMdh = -M * RING_INV_LAMBDA;
    let D = RING_LP_LR - M * M;
    if (D < D_MIN) D = D_MIN;
    // Motional EMF: the coupling itself changes as the ring moves, so the
    // same dM/dh that produces the force also loads both circuits.
    const motional = dMdh * vels;
    const rhsP = vps - r.primaryROhm * ips - motional * irs;
    const rhsR = -r.ringROhm * irs - motional * ips;
    dx[S.primaryIA] = (r.ringLH * rhsP - M * rhsR) / D;
    dx[S.ringCurrentA] = (r.primaryLH * rhsR - M * rhsP) / D;
    const f = ips * irs * dMdh;
    dx[S.velocityMps] = (f - r.ringMassKg * G - r.dragNsm * vels) / r.ringMassKg;
    dx[S.heightM] = vels;
  },
  // Rigid stops: the core shoulder the ring starts on, and the top of the
  // pole. Only the velocity component pushing into the stop is removed, so a
  // ring pressed down by the negative half of the force cycle stays put
  // instead of sinking through the core.
  constrain(x) {
    if (x[S.heightM] < 0) {
      x[S.heightM] = 0;
      if (x[S.velocityMps] < 0) x[S.velocityMps] = 0;
      return true;
    }
    if (x[S.heightM] > RING.poleHeightM) {
      x[S.heightM] = RING.poleHeightM;
      if (x[S.velocityMps] > 0) x[S.velocityMps] = 0;
      return true;
    }
    return false;
  }
};

const ringX = new Float64Array(RING_ODE.state.length);
const ringU: RingInput = { phase0: 0, omega: 0, vPeakDrive: 0 };
const ringStepper: StepperState = { h: 0, errOld: 1e-4 };

/**
 * One frame of the Thomson-ring plant. Mirrors `_stepThomson` in
 * `cpp/src/plant/thomson_plant.cpp`: the catalog integrator (or
 * `state.integratorOverride`), the fixed methods' substep schedule, the
 * double-precision phase accumulator and the rigid stops.
 *
 * @param drive 0..1 from the speed slider (scales the mains supply voltage)
 */
export const stepJumpingRingPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  if (!(dt > 0) || !Number.isFinite(dt)) return;

  const r = RING;
  const d = Math.max(0, Math.min(1, drive));
  let remaining = Math.min(dt, DT_CLAMP_S);

  const x = ringX;
  x[S.primaryIA] = state.ringPrimaryIA ?? 0;
  x[S.ringCurrentA] = state.ringCurrentA ?? 0;
  x[S.velocityMps] = state.ringVelocityMps ?? 0;
  x[S.heightM] = state.ringHeightM ?? 0;
  let phase = state.ringPhase ?? 0;
  const u = ringU;
  u.omega = TWO_PI * TRANSFORMER.fHz;
  u.vPeakDrive = r.primaryVPeak * d;

  const method = integratorFor(RING_ODE, state.integratorOverride);
  if (isAdaptive(method)) {
    // One adaptive advance over the frame; dense output lands it on dt.
    u.phase0 = phase;
    ringStepper.h = state.ringStepH ?? 0;
    ringStepper.errOld = state.ringStepErrOld ?? 1e-4;
    addStats(odeStats, advanceAdaptive(method, JUMPING_RING_PLANT, x, u, remaining, RING_TOL, ringStepper));
    state.ringStepH = ringStepper.h;
    state.ringStepErrOld = ringStepper.errOld;
    phase += u.omega * remaining;
  } else {
    const fixed = method === 'euler' ? eulerFixed : rk4Fixed;
    while (remaining > 1e-8) {
      let nSub = Math.ceil(remaining / H_TARGET_S);
      if (nSub < 8) nSub = 8;
      if (nSub > SUB_MAX) nSub = SUB_MAX;
      const chunk = remaining > H_TARGET_S * SUB_MAX ? H_TARGET_S * SUB_MAX : remaining;
      const hStep = chunk / nSub;
      const omegaH = u.omega * hStep;
      let ok = true;
      for (let sub = 0; sub < nSub; sub++) {
        // t restarts at 0 each substep, so vp sees phase, phase + ω·h/2 and
        // phase + ω·h — the stage phases the hand-written RK4 used.
        u.phase0 = phase;
        const st = fixed(JUMPING_RING_PLANT, 0, hStep, x, u);
        addStats(odeStats, st);
        if (!st.ok) { ok = false; break; }
        phase += omegaH;
      }
      if (!ok) break;
      remaining -= chunk;
    }
  }

  // Wrap to one period: sin() is unchanged, and the C++ plant (which stores
  // the phase as a float) keeps full precision however long the bench runs.
  phase = phase % TWO_PI;
  if (phase < 0) phase += TWO_PI;

  const h = x[S.heightM];
  const kEnd = r.couplingK0 * Math.exp(-h * RING_INV_LAMBDA);
  state.ringPrimaryIA = x[S.primaryIA];
  state.ringCurrentA = x[S.ringCurrentA];
  state.ringVelocityMps = x[S.velocityMps];
  state.ringHeightM = h;
  state.ringPhase = phase;
  // Reported force is the instantaneous one at the state just stored, so the
  // telemetry row and the height it explains are the same sample.
  state.ringForceN = x[S.primaryIA] * x[S.ringCurrentA] * (-kEnd * RING_SQRT_LP_LR * RING_INV_LAMBDA);
  state.ringCouplingK = kEnd;
  state.energyLevel = Math.max(0, Math.min(1, h / Math.max(r.heightRefM, 0.001)));
};

export function createJumpingRingPhysicsState(): Partial<DevicePhysicsState> {
  return {
    ringPrimaryIA: 0,
    ringCurrentA: 0,
    ringHeightM: 0,
    ringVelocityMps: 0,
    ringForceN: 0,
    ringCouplingK: JUMPING_RING.couplingK0,
    ringPhase: 0,
    ringStepH: 0,
    ringStepErrOld: 1e-4,
    energyLevel: 0
  };
}

export const JUMPING_RING_REFERENCES = [
  {
    title: 'Recent Researches in Electricity and Magnetism — the jumping ring',
    authors: 'E. Thomson (reported in J. J. Thomson)',
    year: 1893,
    note: 'The original demonstration this bench lumps: a shorted ring thrown off an AC pole'
  },
  {
    title: 'Elihu Thomson\'s jumping ring in a levitated closed-loop configuration',
    authors: 'P. J. H. Tjossem, E. C. Brost',
    year: 2011,
    note: 'Am. J. Phys. — the coupled-circuit model and why the ring hovers rather than leaves'
  },
  {
    title: 'Analysis of the jumping ring experiment',
    authors: 'C. S. Schneider, J. P. Ertel',
    year: 1998,
    note: 'Am. J. Phys. — mutual inductance falling with height and the resulting force law'
  }
];

const ringComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance, ctx) => {
  const e = instance.physicsState?.energyLevel ?? instance.energyLevel;
  return Math.min(1.0, e * 0.7 + ctx.speedNorm * 0.3);
};

export const jumpingRingPlugin: DevicePlugin = {
  ...catalogIdentity('jumping-ring'),
  description: 'Quanta Magnetics — Thomson Jumping Ring: an aluminium ring sits on an AC-driven iron core as a shorted single turn. The induced ring current opposes the primary (Lenz), the two repel, and the ring jumps — then hovers, because the coupling k(h) and so the lift fall off with height. Watch ring height, induced ring current, primary current, net force, and k(h). Educational Thomson-ring model — no projectile, and no thermal state at all: this ring never heats, glows or melts. JS fallback mirrors the C++ plant; `?wasmPhysics=1` uses the C++ coupled L–M(h) ODE.',
  controlsPanelId: 'jumping-ring-controls',
  particleUniforms: (s) => [
    Math.min(1, Math.abs(s.ringCurrentA ?? 0) / RING.iRingMaxA),
    Math.min(1, (s.ringHeightM ?? 0) / RING.poleHeightM),
    Math.min(1, (s.ringCouplingK ?? 0) / RING.couplingK0),
    0
  ],
  loadDraw: () => import('./jumping-ring-draw'),
  needsPhysicsState: true,
  wasmSkipsJsPhysics: true,
  defaults: {
    particleCount: 3600,
    color: [0.7, 0.8, 0.95],
    cameraOffset: [0, 7, 30]
  },
  references: JUMPING_RING_REFERENCES,
  telemetrySchema: {
    ringHeightM: { label: 'Ring height', unit: 'm', source: 'sim' },
    ringCurrentA: { label: 'Induced ring current', unit: 'A', source: 'sim' },
    ringPrimaryIA: { label: 'Primary current', unit: 'A', source: 'sim' },
    ringForceN: { label: 'Net force on ring', unit: 'N', source: 'sim' },
    ringCouplingK: { label: 'Coupling k(h)', unit: '', source: 'sim' }
  },
  createPhysicsState: createJumpingRingPhysicsState,
  stepPhysics: stepJumpingRingPhysics,
  computeRawEnergy: ringComputeRawEnergy,
  wantsThermalHaze: false
};
