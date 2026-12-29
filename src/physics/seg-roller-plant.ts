/**
 * The SEG roller plant — the TypeScript half (docs/SEG_GEOMETRY.md → Magnetic
 * hold, docs/PHYSICS_CONSTANTS.md → SEG drive law, ADR-0024). The C++ half is
 * cpp/src/plant/seg_rotor.cpp, the same steps in the same order; `test:golden`
 * and `seg-plant.test.mjs` hold the two to each other. Change them together.
 *
 * State: one orbit speed shared by the rings (the cage locks them), and for
 * each ring's set of rollers how far it has moved out and up, both speeds, and
 * its spin. Each substep:
 *
 *   1. orbit     drive − eddy and viscous drag − pickup load
 *   2. hold      magnet pull against the centrifugal load, between the spacer
 *                and the cage; weight against the thrust face
 *   3. grip      friction pulls the spin to no-slip, up to gripMu × contact force
 *   4. losses    rolling on the spacer, thrust bearing
 *
 * With the drive off every one of them can only lose energy: 1 and 2 are
 * implicit steps, 3 is an inelastic exchange, 4 only brakes.
 */
import { SEG_DRIVE, SEG_HOLD } from '../../generated/physics-constants';
import { SEG_FORCE_LAYOUTS, type SegForceLayout, type SegForceRing } from '../../generated/seg-forces';

/** Ring slots in the state; a layout may use fewer. */
export const SEG_RINGS = 3;

/** What the plant reads and writes on a device's `physicsState`. */
export interface SegPlantState {
  /** Orbit speed: the inner ring's over 3000 rpm. Every ring has the same speed along its orbit. */
  segOmega: number;
  /**
   * Drawn roller phase, rad: ∫ segPhaseRate(segOmega) dt on the sim clock
   * (LabSession.stepPlants; src/seg-kinematics.ts). Every roller position —
   * mesh, plan view, field sources, coil pickup — is a function of it.
   */
  segPhase: number;
  /** Per ring: how far the drawn spin has run from no-slip, rad, integrated beside `segPhase`. */
  segSlipPhase: number[];
  corona: number;
  energyLevel: number;
  magneticFieldStrength: number;
  /** Pickup load resistor, ohm (the operator's load slider). */
  segLoadOhm: number;
  /** Index into SEG_FORCE_LAYOUTS: which preset's magnets and masses. */
  segLayoutIndex: number;
  /** +1 alternating ring poles, −1 every ring the same way up. */
  segPolarity: number;
  /** Per ring: how far the rollers have moved out from the spacer, m, and how fast, m/s. */
  segOutM: number[];
  segOutMs: number[];
  /** Per ring: height above the thrust face, m, and m/s. */
  segUpM: number[];
  segUpMs: number[];
  /** Per ring: roller rim speed about its own axis, in units of `segOmega` (equal to it = no slip). */
  segSpin: number[];
}

/** Slower than this along the orbit is standing still, m/s (drag alone never gets to zero). */
const CREEP_MS = 1e-9;

type PerRing = 'segOutM' | 'segOutMs' | 'segUpM' | 'segUpMs' | 'segSpin';

/** The plant at rest, rollers on their spacers. */
export function createSegPlantState(): SegPlantState {
  const zeros = (): number[] => [0, 0, 0];
  return {
    segOmega: 0, segPhase: 0, corona: 0, energyLevel: 0, magneticFieldStrength: 0.5, segLoadOhm: 100,
    segLayoutIndex: 0, segPolarity: 1,
    segSlipPhase: zeros(), segOutM: zeros(), segOutMs: zeros(), segUpM: zeros(), segUpMs: zeros(), segSpin: zeros()
  };
}

/** `segLayoutIndex` of a layout preset. */
export const segLayoutIndex = (preset: string): number => Math.max(0, SEG_FORCE_LAYOUTS.findIndex((l) => l.id === preset));

/** `segPolarity` of the lab setting: +1 alternating ring poles, −1 all the same way up. */
export const segPolaritySign = (setting: unknown): number => (setting === 'same' ? -1 : 1);

/** Which way up a ring's own magnet is, +1 = north; its rollers are the other way up. */
export const segRingPole = (ring: number, polarity: number): number => (polarity < 0 || ring % 2 === 0 ? 1 : -1);

export const segForceLayout = (index: number): SegForceLayout => SEG_FORCE_LAYOUTS[index] ?? SEG_FORCE_LAYOUTS[0];

/** Speed along the orbit at segOmega = 1, m/s. */
export const segRefSpeed = (layout: SegForceLayout): number => layout.rings[0].orbitM * SEG_DRIVE.omegaRefRpm * Math.PI / 30;

/** How far the cage lets a roller move out or up, m. */
export const segClearance = (layout: SegForceLayout): number => layout.gapM * SEG_HOLD.cageClearanceGaps;

/** Orbiting mass at the orbit radii, kg. */
export const segOrbitMass = (layout: SegForceLayout): number => layout.rings.reduce((m, r) => m + r.count * r.massKg, 0);

/** Force that full drive at full field puts on the rollers together, N. */
export const segDriveForce = (layout: SegForceLayout): number =>
  segOrbitMass(layout) * segRefSpeed(layout) / (SEG_DRIVE.heft * SEG_DRIVE.timeScaleS);

/** Drive multiplier of the excitation slider (0..1). */
export const segFieldGain = (excitation: number): number => SEG_DRIVE.fieldBase + SEG_DRIVE.fieldSpan * excitation;

/** Eddy + viscous drag per unit speed, in units of full drive. */
export const segDragFactor = (w: number): number => SEG_DRIVE.eddyK / (1 + w / SEG_DRIVE.eddySpeedArm) + SEG_DRIVE.viscK;

/** Pickup voltage on the operator's gauge, V. */
export const segPickupVolts = (w: number, excitation: number): number =>
  Math.min(SEG_DRIVE.gaugeSpeedMax, w * 100) * excitation * SEG_DRIVE.gaugeVoltsPerSpeed;

/** The drawn corona for a speed: 0 below `coronaStart`, full `coronaSpan` above it. */
export const segCorona = (w: number): number => Math.max(0, Math.min(1, (w - SEG_DRIVE.coronaStart) / SEG_DRIVE.coronaSpan));

/** One coefficient of a ring's energy table for a polarity (see SegForceFit). */
const coef = (r: SegForceRing, polarity: number, i: number): number => r.even[i] - (polarity < 0 ? -1 : 1) * r.odd[i];

/** Magnet pull toward the axis on one roller, N, at `out` and `up` metres from its place. */
export const segPull = (r: SegForceRing, polarity: number, out: number, up: number): number =>
  coef(r, polarity, 0) + out * (coef(r, polarity, 1) + out * coef(r, polarity, 2)) + up * up * coef(r, polarity, 4);

/** Magnet force up on one roller, N. */
export const segLift = (r: SegForceRing, polarity: number, out: number, up: number): number =>
  -2 * up * (coef(r, polarity, 3) + out * coef(r, polarity, 4));

/**
 * Put a layout's rollers where the present speed has them: on the spacer while
 * the magnets can hold them there, against the cage beyond that. Rolling.
 */
export function seatSegRollers(state: SegPlantState, layoutIndex: number): void {
  state.segLayoutIndex = layoutIndex;
  for (const key of ['segOutMs', 'segUpM', 'segUpMs'] as const) state[key].fill(0);
  state.segSpin.fill(state.segOmega);
  const layout = segForceLayout(layoutIndex);
  const v = state.segOmega * segRefSpeed(layout);
  layout.rings.forEach((r, i) => {
    const holds = segPull(r, state.segPolarity, 0, 0) >= r.massKg * v * v / r.orbitM;
    state.segOutM[i] = holds ? 0 : segClearance(layout);
  });
}

/** Equal substeps no longer than `substepS`; the margin absorbs a float32 dt. */
export const segSubsteps = (dt: number): number => Math.max(1, Math.ceil(dt / SEG_DRIVE.substepS - 1e-4));

/**
 * One implicit step of a roller along one axis, between a stop at 0 and one at
 * `max`: `force` and `stiffness` (−dF/dx, where positive) at the old position.
 * Hitting a stop is inelastic. Returns the push of the stop at 0, N.
 */
function slide(pos: number[], vel: number[], i: number, force: number, stiffness: number, mass: number, h: number, max: number): number {
  const inertia = 1 + h / SEG_HOLD.dampingS + h * h * Math.max(0, stiffness) / mass;
  const free = (vel[i] + h * force / mass) / inertia;
  const at = pos[i] + h * free;
  const to = Math.max(0, Math.min(max, at));
  vel[i] = to === at ? free : (to - pos[i]) / h;
  pos[i] = to;
  return at < 0 ? mass * inertia * (vel[i] - free) / h : 0;
}

/** Orbital inertia as the rollers stand, in kg of `segOrbitMass`: a roller further out counts for more. */
export function segInertia(layout: SegForceLayout, outM: readonly number[]): number {
  return layout.rings.reduce((m, r, i) => m + r.count * r.massKg * (1 + outM[i] / r.orbitM) ** 2, 0);
}

/** Step the SEG plant over `dt` seconds at `drive` 0..1. */
export function stepSegPlant(state: SegPlantState, dt: number, drive: number): void {
  if (!(dt > 0)) return;
  const layout = segForceLayout(state.segLayoutIndex);
  const { rings } = layout;
  const polarity = state.segPolarity;
  const vRef = segRefSpeed(layout);
  const clearance = segClearance(layout);
  const fullDrive = segDriveForce(layout);
  const field = segFieldGain(state.magneticFieldStrength);
  const { segOutM: out, segUpM: up } = state;
  const spin = rings.map((_r, i) => Math.max(0, state.segSpin[i]) * vRef);
  const contact = rings.map(() => 0);
  const weight = rings.map(() => 0);
  const n = segSubsteps(dt);
  const h = dt / n;
  let v = Math.max(0, state.segOmega) * vRef;
  let mass = segInertia(layout, out);

  for (let step = 0; step < n; step++) {
    // 1. Orbit. The drag factors are taken at the old speed and applied to the
    // new one, so a step can neither overshoot zero nor, undriven, add speed.
    const w = v / vRef;
    const volts = segPickupVolts(w, state.magneticFieldStrength);
    const drag = fullDrive * segDragFactor(w) / vRef
      + (v > 0 && state.segLoadOhm > 0 ? volts * volts / (state.segLoadOhm * v * v) : 0);
    v = (v + h * fullDrive * drive * field / mass) / (1 + h * drag / mass);

    // 2. Hold. Moving out keeps the angular momentum, so it slows the orbit.
    rings.forEach((r, i) => {
      const load = r.massKg * v * v / r.orbitM;
      const share = r.count * r.massKg / mass;
      contact[i] = slide(
        out, state.segOutMs, i,
        load * (1 + out[i] / r.orbitM) - segPull(r, polarity, out[i], up[i]),
        coef(r, polarity, 1) + 2 * out[i] * coef(r, polarity, 2) + load * (4 * share - 1) / r.orbitM,
        r.massKg, h, clearance
      );
      weight[i] = slide(
        up, state.segUpMs, i,
        segLift(r, polarity, out[i], up[i]) - r.massKg * SEG_HOLD.gravityMs2,
        2 * (coef(r, polarity, 3) + out[i] * coef(r, polarity, 4)),
        r.massKg, h, clearance
      );
      const next = segInertia(layout, out);
      v *= mass / next;
      mass = next;
    });

    // 3. Grip. Rings whose friction can match the speeds turn with the orbit;
    // the others get all the friction there is.
    let turning = mass;
    let momentum = mass * v;
    const grips = rings.map((r, i) => {
      if (!(contact[i] > 0)) return false;
      const inertia = r.count * r.spinInertiaRatio * r.massKg;
      turning += inertia;
      momentum += inertia * spin[i];
      return true;
    });
    for (let pass = 0; pass < rings.length; pass++) {
      let settled = true;
      rings.forEach((r, i) => {
        if (!grips[i]) return;
        const inertia = r.count * r.spinInertiaRatio * r.massKg;
        const needed = inertia * (momentum / turning - spin[i]);
        const limit = SEG_HOLD.gripMu * contact[i] * r.count * h;
        if (Math.abs(needed) <= limit) return;
        const given = Math.sign(needed) * limit;
        turning -= inertia;
        momentum -= inertia * spin[i] + given;
        spin[i] += given / inertia;
        grips[i] = false;
        settled = false;
      });
      if (settled) break;
    }
    v = momentum / turning;

    // 4. Losses that need no speed to exist: they bring the rollers to rest.
    let brake = 0;
    rings.forEach((r, i) => {
      const loss = r.count * (SEG_HOLD.rollingC * contact[i] + SEG_HOLD.bearingMu * weight[i]);
      if (grips[i]) brake += loss;
      else spin[i] = Math.max(0, spin[i] - h * loss / (r.count * r.spinInertiaRatio * r.massKg));
    });
    v = Math.max(0, v - h * brake / turning);
    if (v < CREEP_MS) v = 0;
    grips.forEach((grip, i) => { if (grip) spin[i] = v; });
  }

  const w = v / vRef;
  state.segOmega = w;
  spin.forEach((s, i) => { state.segSpin[i] = s / vRef; });
  state.corona = segCorona(w) * field;
  state.energyLevel = w;
}

/**
 * `SegState` (cpp/src/plant/seg_rotor.h) as floats, in order: what crosses to
 * the C++ plant before a step and back after it. `seg-plant.test.mjs` checks
 * it against the catalog's `state` block. `segPhase` is sent, not read back,
 * and `segSlipPhase` stays here: the session integrates both (src/seg-kinematics.ts).
 */
export const SEG_STATE_SCALARS = [
  'segOmega', 'corona', 'energyLevel', 'magneticFieldStrength', 'segLoadOhm', 'segLayoutIndex', 'segPolarity'
] as const;
export const SEG_STATE_RINGS: readonly PerRing[] = ['segOutM', 'segOutMs', 'segUpM', 'segUpMs', 'segSpin'];
export const SEG_STATE_FLOATS = SEG_STATE_SCALARS.length + SEG_STATE_RINGS.length * SEG_RINGS + 1;

export function writeSegState(state: SegPlantState, to: Float32Array): void {
  let at = 0;
  for (const key of SEG_STATE_SCALARS) to[at++] = state[key];
  for (const key of SEG_STATE_RINGS) for (let i = 0; i < SEG_RINGS; i++) to[at++] = state[key][i];
  to[at] = state.segPhase;
}

export function readSegState(state: SegPlantState, from: Float32Array): void {
  let at = 0;
  for (const key of SEG_STATE_SCALARS) state[key] = from[at++];
  for (const key of SEG_STATE_RINGS) for (let i = 0; i < SEG_RINGS; i++) state[key][i] = from[at++];
}

/** Copy a whole plant state; the arrays stay the target's own. */
export function copySegState(from: SegPlantState, to: SegPlantState): void {
  for (const key of SEG_STATE_SCALARS) to[key] = from[key];
  for (const key of SEG_STATE_RINGS) to[key] = [...from[key]];
  to.segPhase = from.segPhase;
  to.segSlipPhase = [...from.segSlipPhase];
}
