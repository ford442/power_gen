/**
 * Hall-effect sensor bench — Quanta classroom metrology demo. Pairs with
 * Homopolar / Halbach (current-carrying conductor in a magnetic field).
 *
 * Lumped model: a conducting strip carries current I through a
 * perpendicular field B. The Lorentz force on the moving carriers piles up
 * charge across the strip width until the resulting transverse E-field
 * balances it, giving the classic Hall voltage:
 *
 *   V_H = I·B / (n·e·t)        R_H = 1 / (n·e)
 *
 * where n is the carrier density, e the elementary charge, t the strip
 * thickness. A classroom toggle switches n/t between a doped-semiconductor
 * sample (large, easily-read V_H) and a metal sample (tiny V_H — the same
 * current and field, but ~1e7× smaller signal, which is *why* semiconductor
 * Hall probes are used in practice).
 *
 * I and B here are both driven by the shared speed/drive control, and that
 * stays the default (an honest, isolated classroom bench). Under
 * `?fieldCoupling=1` the `FieldNetwork` writes `hallFieldCoupledT` and B
 * instead tracks `halbach-viz`'s clamped peak |B| — still a simulated
 * estimate, not a metrology reading. See ADR-0011 and docs/DEVICE_GALLERY.md.
 *
 * Educational model — not a calibrated metrology instrument. Shader/wasm
 * indices: physics/devices.json (codegen) — do not hardcode.
 *
 * References: Hall, E. H. (1879), "On a New Action of the Magnet on
 * Electric Currents".
 */

import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { catalogIdentity } from '../../../generated/device-catalog';
import { HALL, HALL_CARRIER_PROFILES, PHYSICAL_CONSTANTS } from '../../../generated/physics-constants';

export { HALL, HALL_CARRIER_PROFILES };

const ELEMENTARY_CHARGE = PHYSICAL_CONSTANTS.E_CHARGE;

/** V_H = I·B / (n·e·t). */
export function hallVoltage(currentA: number, fieldT: number, carrier: keyof typeof HALL_CARRIER_PROFILES): number {
  const { n, tM } = HALL_CARRIER_PROFILES[carrier];
  return (currentA * fieldT) / (n * ELEMENTARY_CHARGE * tM);
}

/** R_H = 1 / (n·e). */
export function hallCoefficient(carrier: keyof typeof HALL_CARRIER_PROFILES): number {
  const { n } = HALL_CARRIER_PROFILES[carrier];
  return 1 / (n * ELEMENTARY_CHARGE);
}

/** Toggle semiconductor vs. metal sample — classroom switch (mirrors transformer's leakage toggle). */
export function setHallCarrierType(
  state: Partial<DevicePhysicsState> | null | undefined,
  carrier: 'semiconductor' | 'metal'
): void {
  if (!state) return;
  state.hallCarrierType = carrier;
}

/** The B this step aims for: the coupled setpoint when one is present, else drive. */
export function hallFieldTargetT(state: Partial<DevicePhysicsState>, drive: number): number {
  const coupled = state.hallFieldCoupledT;
  if (typeof coupled === 'number' && Number.isFinite(coupled)) {
    return Math.max(0, Math.min(HALL.bMaxT, coupled));
  }
  return Math.max(0, Math.min(1, drive)) * HALL.bMaxT;
}

/**
 * I tracks the shared drive control; B tracks it too unless a coupled setpoint
 * is present (`?fieldCoupling=1`). Both are smoothed with the same τ, so a
 * slider move — or a coupling toggle — reads as a brief transient rather than a
 * step. V_H/R_H are pure algebraic functions of the instantaneous I, B, and
 * carrier profile — no ODE stiffness here.
 *
 * @param drive 0..1 from the speed slider
 */
export const stepHallPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const d = Math.max(0, Math.min(1, drive));
  const carrier = state.hallCarrierType ?? 'semiconductor';

  const iTarget = d * HALL.iMaxA;
  const bTarget = hallFieldTargetT(state, d);
  const alpha = Math.min(1, dt / HALL.smoothingTau);
  const current = (state.hallCurrent ?? 0) + (iTarget - (state.hallCurrent ?? 0)) * alpha;
  const fieldT = (state.hallFieldT ?? 0) + (bTarget - (state.hallFieldT ?? 0)) * alpha;

  state.hallCurrent = current;
  state.hallFieldT = fieldT;
  state.hallCarrierType = carrier;
  state.hallVoltage = hallVoltage(current, fieldT, carrier);
  state.hallCoeff = hallCoefficient(carrier);
  state.energyLevel = Math.min(1, d);
};

export function createHallPhysicsState(): Partial<DevicePhysicsState> {
  return {
    hallCurrent: 0,
    hallFieldT: 0,
    hallFieldCoupledT: null,
    hallCarrierType: 'semiconductor',
    hallVoltage: 0,
    hallCoeff: hallCoefficient('semiconductor'),
    energyLevel: 0
  };
}

export const HALL_REFERENCES = [
  {
    title: 'On a New Action of the Magnet on Electric Currents',
    authors: 'E. H. Hall',
    year: 1879,
    note: 'Original discovery of the Hall effect'
  },
  {
    title: 'Solid State Physics (carrier density and the Hall coefficient)',
    authors: 'N. W. Ashcroft, N. D. Mermin',
    year: 1976,
    note: 'R_H = 1/(ne); typical metal vs. semiconductor carrier densities'
  }
];

const hallComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance, ctx) => {
  const e = instance.physicsState?.energyLevel ?? instance.energyLevel;
  return Math.min(1.0, e * 0.7 + ctx.speedNorm * 0.3);
};

export const hallPlugin: DevicePlugin = {
  ...catalogIdentity('hall'),
  description: 'Quanta Magnetics — Hall-Effect Bench: current-carrying strip in a transverse B field. Toggle semiconductor vs. metal carrier density; watch Hall voltage, current, field, and Hall coefficient. Educational model — not a calibrated metrology instrument. JS algebraic fallback; `?wasmPhysics=1` uses the C++ plant.',
  controlsPanelId: 'hall-controls',
  particleUniforms: (s) => [Math.min(1, (s.hallCurrent ?? 0) / HALL.iMaxA), Math.min(1, (s.hallFieldT ?? 0) / HALL.bMaxT), 0, 0],
  loadDraw: () => import('./hall-effect-draw'),
  needsPhysicsState: true,
  wasmSkipsJsPhysics: true,
  defaults: {
    particleCount: 3200,
    color: [0.3, 0.75, 0.95],
    cameraOffset: [0, 2.2, 8]
  },
  references: HALL_REFERENCES,
  telemetrySchema: {
    hallVoltage: { label: 'Hall voltage', unit: 'V', source: 'sim' },
    hallCurrent: { label: 'Strip current', unit: 'A', source: 'sim' },
    hallFieldT: { label: 'Field B', unit: 'T', source: 'sim' },
    hallCoeff: { label: 'Hall coefficient R_H', unit: 'm³/C', source: 'sim' }
  },
  createPhysicsState: createHallPhysicsState,
  stepPhysics: stepHallPhysics,
  computeRawEnergy: hallComputeRawEnergy,
  wantsThermalHaze: false
};
