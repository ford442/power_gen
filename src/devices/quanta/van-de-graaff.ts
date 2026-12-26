/**
 * Van de Graaff generator — Quanta classroom electrostatics demo. Pairs with
 * Kelvin's Thunderstorm (both build voltage via charge separation + spark
 * breakdown, not free energy).
 *
 * Lumped model: a charged belt carries current onto an isolated conducting
 * sphere. Sphere voltage follows Q = CV for an isolated sphere
 * (C = 4πε₀r); air leakage bleeds charge slowly, and a spark gap discharges
 * the sphere once V crosses the breakdown threshold for the gap distance
 * (E ≈ 3 MV/m in dry air — the same rule-of-thumb Kelvin's plant uses).
 *
 * Educational model — classroom electrostatics, not a high-voltage
 * engineering design. Shader/wasm indices: physics/devices.json (codegen) —
 * do not hardcode.
 *
 * References: standard undergrad electrostatics (Van de Graaff, 1929 —
 * "A 1,500,000 Volt Electrostatic Generator").
 */

import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { catalogIdentity } from '../../../generated/device-catalog';
import { VDG, PHYSICAL_CONSTANTS, KELVIN_CONSTANTS } from '../../../generated/physics-constants';

export { VDG };

/** Isolated-sphere capacitance C = 4πε₀r. */
export const VDG_CAPACITANCE_F = 4 * Math.PI * PHYSICAL_CONSTANTS.EPSILON_0 * VDG.sphereRadiusM;
/** Breakdown voltage for the configured spark-gap distance (same E as Kelvin). */
export const VDG_V_BREAK = KELVIN_CONSTANTS.E_BREAKDOWN_VM * VDG.gapM;

/**
 * Belt charge transport → isolated-sphere voltage → spark-gap breakdown.
 * `dQ/dt = beltCurrentA(drive) − V/R_leak`; on `V ≥ V_break` the sphere
 * discharges to a small fraction of its charge and a spark timer starts.
 *
 * @param drive 0..1 from the speed slider (belt motor speed)
 */
export const stepVdgPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const d = Math.max(0, Math.min(1, drive));
  const beltMps = d * VDG.beltMaxMps;
  const beltCurrentA = d * VDG.beltMaxCurrentA;

  let chargeC = state.vdgChargeC ?? 0;
  let sparkTimer = state.vdgSparkTimer ?? 0;
  let sparkAccum = state.vdgSparkAccum ?? 0;
  let windowT = state.vdgSparkWindowT ?? 0;
  let sparkHz = state.vdgSparkHz ?? 0;

  const voltageBefore = chargeC / VDG_CAPACITANCE_F;
  const leakageA = voltageBefore / VDG.leakageROhm;
  chargeC = Math.max(0, chargeC + (beltCurrentA - leakageA) * dt);

  let voltage = chargeC / VDG_CAPACITANCE_F;
  if (sparkTimer > 0) {
    sparkTimer = Math.max(0, sparkTimer - dt);
  } else if (voltage >= VDG_V_BREAK) {
    chargeC *= VDG.sparkDischargeFrac;
    voltage = chargeC / VDG_CAPACITANCE_F;
    sparkTimer = VDG.sparkDurS;
    sparkAccum += 1;
  }

  // Rate over the *nominal* window, with the overshoot carried into the
  // next one: dividing by the accumulated `windowT` made the reading depend
  // on which frame the sum happened to cross 1 s, which differs by a frame
  // (≈1.7 %) between this plant's float64 sum and the C++ plant's float32
  // one. Mirrors _stepVdg in cpp/src/plant/vdg_plant.cpp.
  windowT += dt;
  if (windowT >= VDG.sparkRateWindowS) {
    sparkHz = sparkAccum / VDG.sparkRateWindowS;
    sparkAccum = 0;
    windowT -= VDG.sparkRateWindowS;
  }

  state.vdgChargeC = chargeC;
  state.vdgVoltage = voltage;
  state.vdgBeltMps = beltMps;
  state.vdgSparkTimer = sparkTimer;
  state.vdgSparkAccum = sparkAccum;
  state.vdgSparkWindowT = windowT;
  state.vdgSparkHz = sparkHz;
  state.energyLevel = Math.min(1, d * 0.4 + Math.min(1, voltage / VDG_V_BREAK) * 0.6);
};

export function createVdgPhysicsState(): Partial<DevicePhysicsState> {
  return {
    vdgChargeC: 0,
    vdgVoltage: 0,
    vdgBeltMps: 0,
    vdgSparkTimer: 0,
    vdgSparkAccum: 0,
    vdgSparkWindowT: 0,
    vdgSparkHz: 0,
    energyLevel: 0
  };
}

export const VDG_REFERENCES = [
  {
    title: 'A 1,500,000 Volt Electrostatic Generator',
    authors: 'R. J. Van de Graaff',
    year: 1929,
    note: 'Original belt-charging electrostatic generator design'
  },
  {
    title: 'Introduction to Electrodynamics (capacitance of an isolated sphere)',
    authors: 'D. J. Griffiths',
    year: 2017,
    note: 'C = 4πε₀r for an isolated conducting sphere; classroom breakdown-field estimate'
  }
];

const vdgComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance, ctx) => {
  const e = instance.physicsState?.energyLevel ?? instance.energyLevel;
  return Math.min(1.0, e * 0.8 + ctx.speedNorm * 0.2);
};

export const vdgPlugin: DevicePlugin = {
  ...catalogIdentity('vdg'),
  description: 'Quanta Magnetics — Van de Graaff Generator: belt-charged isolated sphere with leakage and a spark gap. Watch sphere voltage, belt speed, charge, and spark rate. Educational model — classroom electrostatics, not a high-voltage engineering design. JS charge/voltage fallback; `?wasmPhysics=1` uses the C++ belt-charge ODE.',
  particleUniforms: (s) => [Math.min(1, (s.vdgVoltage ?? 0) / VDG_V_BREAK), (s.vdgSparkHz ?? 0) > 0 ? 1 : 0, 0, 0],
  loadDraw: () => import('./van-de-graaff-draw'),
  needsPhysicsState: true,
  wasmSkipsJsPhysics: true,
  defaults: {
    particleCount: 3600,
    color: [0.8, 0.85, 0.95],
    cameraOffset: [0, 2.8, 9]
  },
  references: VDG_REFERENCES,
  telemetrySchema: {
    vdgVoltage: { label: 'Sphere voltage', unit: 'V', source: 'sim' },
    vdgBeltMps: { label: 'Belt speed', unit: 'm/s', source: 'sim' },
    vdgChargeC: { label: 'Sphere charge', unit: 'C', source: 'sim' },
    vdgSparkHz: { label: 'Spark rate', unit: 'Hz', source: 'sim' }
  },
  createPhysicsState: createVdgPhysicsState,
  stepPhysics: stepVdgPhysics,
  computeRawEnergy: vdgComputeRawEnergy,
  wantsThermalHaze: false
};
