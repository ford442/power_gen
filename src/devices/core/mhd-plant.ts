/**
 * MHD Hartmann duct — JS plant fallback.
 * WASM channel plant remains authoritative with `?wasmPhysics=1`.
 * The drawing is mhd-draw.ts; the velocity profile its parcels follow is
 * mhd-parcels.ts.
 */

import { MHD } from '../../../generated/physics-constants';
import { mhdFieldT, mhdHartmannNumber, mhdOutputs, mhdStepSpeed } from '../../physics/mhd-duct';
import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';

/**
 * Channel parameters — the single set shared with the C++ plant. Generated
 * from physics/constants.json (`mhd` block) into `MHD` (TS) and
 * `power_gen::MhdConstants` (C++). Do not re-literal SI numbers here; edit
 * the JSON and rerun `npm run codegen:constants`.
 */
export const MHD_PARAMS = MHD;
export { MHD };

/**
 * The JS plant: the pump against the profile's own wall friction and the
 * Lorentz force on the current the load draws (physics/mhd-duct.ts — the
 * same balance as `_stepMHD` in C++).
 */
export const stepMhdPhysics: NonNullable<DevicePlugin['stepPhysics']> = (state, dt, drive) => {
  const m = MHD_PARAMS;
  const bFieldT = mhdFieldT(drive, m);
  const flowU = mhdStepSpeed(state.mhdFlowU ?? 0, dt, drive, m);
  const out = mhdOutputs(flowU, bFieldT, m);

  state.mhdFlowU = flowU;
  state.mhdBFieldT = bFieldT;
  state.mhdHartmann = mhdHartmannNumber(bFieldT, m);
  state.mhdVoltage = out.voltageV;
  state.mhdCurrent = out.currentA;
  state.mhdPowerW = out.powerW;
  state.energyLevel = Math.min(1, flowU / m.flowUMaxMps);
};

export function createMhdPhysicsState(): Partial<DevicePhysicsState> {
  // Seeded at rest with the drive-zero field, exactly like MHDState's C++
  // defaults — the pump drive is what develops flow.
  return {
    mhdFlowU: 0,
    mhdBFieldT: MHD_PARAMS.bFieldBaseT,
    mhdHartmann: 0,
    mhdVoltage: 0,
    mhdCurrent: 0,
    mhdPowerW: 0,
    energyLevel: 0
  };
}
