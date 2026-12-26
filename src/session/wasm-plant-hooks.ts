/**
 * How each C++ focus plant meets the session: what it writes into the bench's
 * state, and which device-side knobs it reads. Keyed by catalog id; a new
 * `wasmMode` bench adds a row here (device-plugin-contract.test.mjs checks that
 * each has one) and apply-wasm-plant.ts stays as it is. A JS-only bench needs
 * nothing. Used on the main thread and in the plant worker, which does not
 * load the device plugins — hence a table and not a DevicePlugin field.
 */
import { segWasm } from '../wasm/seg-physics-bridge';
import { getHeronLayout } from '../heron-layout';
import { PHYSICAL_CONSTANTS } from '../../generated/physics-constants';
import type { DevicePhysicsState } from '../renderers/shared/device-physics';
import type { SessionDevice, WasmModePlant } from './apply-wasm-plant';

export interface WasmPlantHooks {
  /** Copy the stepped plant into the bench's state. */
  write: (state: DevicePhysicsState, plant: WasmModePlant, device: SessionDevice) => void;
  /**
   * Push the bench's knobs into the C++ plant before it steps. False when the
   * loaded binary refused one that is in use: the JS plant, which honours it,
   * then keeps the bench (the artefact is committed by CI on main, so a branch
   * checkout can lag the C++ source).
   */
  syncKnobs?: (state: DevicePhysicsState | null) => boolean;
  /** Logged once when `syncKnobs` returns false. */
  refusedWarning?: string;
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const WASM_PLANT_HOOKS: Readonly<Record<string, WasmPlantHooks | undefined>> = {
  heron: {
    // The layout preset's pipe, nozzle and head ceiling: the C++ plant has
    // only the classic numbers built in.
    syncKnobs(heron) {
      segWasm.setHeronLayout?.(getHeronLayout(heron?.heronLayoutId));
      return true;
    },
    write(heron, plant) {
      heron.heronHead = plant.head ?? heron.heronHead;
      heron.heronVExit = plant.vExit ?? heron.heronVExit;
      heron.heronFlowRateLmin = plant.flowLmin ?? 0;
      heron.heronPressureKPa = plant.pressureKPa ?? 0;
      heron.heronJetIdealM = (heron.heronVExit * heron.heronVExit) / (2 * PHYSICAL_CONSTANTS.G);
      // Same normalisation as the JS plant: the exit speed over the preset's
      // frictionless ceiling C_d·√(2·g·H_max).
      const layout = getHeronLayout(heron.heronLayoutId);
      heron.heronHeadMax = layout.headMaxM;
      const vRef = Math.sqrt(2 * PHYSICAL_CONSTANTS.G * layout.headMaxM) * (layout.dischargeCoeff ?? 0.35);
      heron.energyLevel = Math.min(1, heron.heronVExit / Math.max(vRef, 0.5));
    }
  },
  kelvin: {
    // ChargeNetwork already wrote the seed (null when uncoupled); a negative V
    // clears it in the C++ plant (ADR-0013).
    syncKnobs(kelvin) {
      const seedV = kelvin?.kelvinSeedCoupledV;
      const wantsSeed = isNumber(seedV);
      const accepted = segWasm.setKelvinSeedV?.(wantsSeed ? seedV : -1) ?? false;
      // What the liquid picture measured landing in the collectors; absent = everything.
      const landed = kelvin?.kelvinCollectionEff;
      segWasm.setKelvinCollectionEfficiency?.(isNumber(landed) ? landed : -1);
      return !wantsSeed || accepted;
    },
    refusedWarning: 'sim_core.wasm predates setKelvinSeedV — keeping the JS Kelvin '
      + 'plant while charge coupling is on, so the reported V matches the coupled seed.',
    write(kelvin, plant) {
      kelvin.kelvinV = plant.voltage ?? 0;
      kelvin.kelvinVoltageN = plant.voltageN ?? 0;
      kelvin.kelvinE = plant.E ?? 0;
      kelvin.kelvinSparkTimer = plant.sparkTimer ?? 0;
      kelvin.kelvinLandedShare = plant.landedShare ?? 1;
      kelvin.energyLevel = kelvin.kelvinVoltageN;
    }
  },
  solar: {
    write(solar, plant, device) {
      if (typeof plant.battery !== 'number') return;
      device.batteryCharge = plant.battery;
      solar.batteryCharge = plant.battery;
      solar.energyLevel = plant.battery;
    }
  },
  peltier: {
    // Catalog setpoints: the load slider and the current direction.
    syncKnobs(peltier) {
      segWasm.setPeltierLoadW?.(peltier?.peltierLoadW ?? 0);
      segWasm.setPeltierPolarity?.(peltier?.peltierPolarity ?? 1);
      return true;
    },
    write(peltier, plant) {
      peltier.peltierHotK = plant.hotK ?? peltier.peltierHotK;
      peltier.peltierColdK = plant.coldK ?? peltier.peltierColdK;
      peltier.peltierDeltaT = plant.deltaT ?? 0;
      peltier.peltierVoltage = plant.voltage ?? 0;
      peltier.peltierCurrent = plant.current ?? 0;
      peltier.peltierPowerW = plant.powerW ?? 0;
      peltier.peltierCOP = plant.cop ?? 0;
      peltier.peltierQcW = plant.qcW ?? 0;
      peltier.peltierQhW = plant.qhW ?? 0;
      writePeltierProfile(peltier, plant);
      peltier.energyLevel = plant.energyLevel ?? 0;
    }
  },
  mhd: {
    write(mhd, plant) {
      mhd.mhdFlowU = plant.flowU ?? 0;
      mhd.mhdBFieldT = plant.bFieldT ?? 0;
      mhd.mhdHartmann = plant.hartmann ?? 0;
      mhd.mhdVoltage = plant.voltage ?? 0;
      mhd.mhdCurrent = plant.current ?? 0;
      mhd.mhdPowerW = plant.powerW ?? 0;
      mhd.energyLevel = plant.energyLevel ?? 0;
    }
  },
  maglev: {
    write(maglev, plant) {
      maglev.maglevGap = plant.gap ?? maglev.maglevGap;
      maglev.maglevGapVel = plant.gapVel ?? maglev.maglevGapVel;
      maglev.maglevGapMm = plant.gapMm ?? 0;
      maglev.maglevFieldT = plant.fieldT ?? 0;
      maglev.maglevLiftN = plant.liftN ?? 0;
      maglev.maglevRpm = plant.rpm ?? 0;
      maglev.energyLevel = plant.energyLevel ?? 0;
    }
  },
  homopolar: {
    write(homo, plant) {
      homo.homopolarOmega = plant.omega ?? 0;
      homo.homopolarAngle = plant.angle ?? 0;
      homo.homopolarRpm = plant.rpm ?? 0;
      homo.homopolarEmfV = plant.emfV ?? 0;
      homo.homopolarCurrentA = plant.currentA ?? 0;
      homo.homopolarCurrent = plant.currentA ?? 0;
      homo.homopolarFieldT = plant.fieldT ?? 0;
      homo.energyLevel = plant.energyLevel ?? 0;
    }
  },
  transformer: {
    syncKnobs(xfmr) {
      segWasm.setTransformerLeakage?.(!!xfmr?.transformerLeakage);
      return true;
    },
    write(xfmr, plant) {
      xfmr.transformerIpA = plant.i1 ?? 0;
      xfmr.transformerIsA = plant.i2 ?? 0;
      xfmr.transformerVp = plant.v1 ?? 0;
      xfmr.transformerVs = plant.v2 ?? 0;
      xfmr.transformerK = plant.k ?? xfmr.transformerK;
      xfmr.transformerFluxN = plant.fluxN ?? 0;
      xfmr.energyLevel = plant.energyLevel ?? 0;
    }
  },
  vdg: {
    write(vdg, plant) {
      vdg.vdgVoltage = plant.voltage ?? 0;
      vdg.vdgBeltMps = plant.beltMps ?? 0;
      vdg.vdgChargeC = plant.chargeC ?? 0;
      vdg.vdgSparkHz = plant.sparkHz ?? 0;
      vdg.energyLevel = plant.energyLevel ?? 0;
    }
  },
  hall: {
    // FieldNetwork already wrote the coupled B (null when uncoupled); a negative
    // T tells the C++ plant to fall back to its own drive-derived B (ADR-0011).
    syncKnobs(hall) {
      segWasm.setHallCarrierMetal?.(hall?.hallCarrierType === 'metal');
      const coupledT = hall?.hallFieldCoupledT;
      const wantsCoupling = isNumber(coupledT);
      const accepted = segWasm.setHallFieldCoupledT?.(wantsCoupling ? coupledT : -1) ?? false;
      return !wantsCoupling || accepted;
    },
    refusedWarning: 'sim_core.wasm predates setHallFieldCoupledT — keeping the JS Hall '
      + 'plant while field coupling is on, so the reported B matches the coupled setpoint.',
    write(hall, plant) {
      hall.hallVoltage = plant.voltage ?? 0;
      hall.hallCurrent = plant.current ?? 0;
      hall.hallFieldT = plant.fieldT ?? 0;
      hall.hallCoeff = plant.coeff ?? 0;
      hall.energyLevel = plant.energyLevel ?? 0;
    }
  },
  'lorentz-sled': {
    // Local bench slider or FieldNetwork setpoint — both land in lorentzFieldT,
    // so the C++ plant and the JS fallback step from the same B either way.
    syncKnobs(sled) {
      if (sled?.lorentzFieldT != null) segWasm.setLorentzFieldT?.(sled.lorentzFieldT);
      return true;
    },
    write(sled, plant) {
      sled.lorentzSledVms = plant.sledVms ?? 0;
      sled.lorentzCurrentA = plant.currentA ?? 0;
      sled.lorentzFieldT = plant.fieldT ?? 0;
      sled.lorentzForceN = plant.forceN ?? 0;
      sled.lorentzPositionM = plant.positionM ?? 0;
      sled.energyLevel = plant.energyLevel ?? 0;
    }
  },
  'jumping-ring': {
    write(ring, plant) {
      ring.ringHeightM = plant.ringHeightM ?? 0;
      ring.ringCurrentA = plant.ringCurrentA ?? 0;
      ring.ringPrimaryIA = plant.ringPrimaryIA ?? 0;
      ring.ringForceN = plant.ringForceN ?? 0;
      ring.ringCouplingK = plant.ringCouplingK ?? 0;
      ring.energyLevel = plant.energyLevel ?? 0;
    }
  }
};

/**
 * Mirror the C++ cooler's temperatures into `peltierNodesK` for the mesh.
 * Only the four end nodes cross the bridge each frame; the leg cells between
 * the plates are filled with the straight line joining them — what the mesh
 * needs, not the plant's state (a snapshot reads the C++ vector itself).
 */
function writePeltierProfile(peltier: DevicePhysicsState, plant: WasmModePlant): void {
  const nodes = peltier.peltierNodesK;
  if (!nodes || nodes.length < 4) return;
  const n = nodes.length;
  const cold = plant.coldK ?? nodes[1];
  const hot = plant.hotK ?? nodes[n - 2];
  nodes[0] = plant.blockK || cold;
  nodes[1] = cold;
  nodes[n - 2] = hot;
  nodes[n - 1] = plant.sinkK || hot;
  const cells = n - 4;
  for (let i = 0; i < cells; i++) nodes[2 + i] = cold + ((hot - cold) * (i + 0.5)) / cells;
}
