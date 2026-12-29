/**
 * Register built-in core apparatus update/render strategies into the device registry.
 * Dashboard layout comes from DEVICE_CONFIG via each plugin's `defaults`.
 */

import { catalogIdentity } from '../../../generated/device-catalog';
import { registerDevice } from '../device-registry.js';
import { DEVICE_CONFIG } from '../device-config';
import { DEVICE_MESH_LAYOUTS } from '../../device-mesh-layouts';
import type { DevicePlugin } from '../types';
import {
  segGetComputeSpeed,
  segUpdateDynamics,
  segComputeRawEnergy,
  segUpdateEffects
} from './seg-update.js';
import {
  heronSyncAfterPhysics,
  heronComputeRawEnergy,
  heronUpdateFlowPaths,
  heronUpdateEffects
} from './heron-update.js';
import {
  kelvinSyncAfterPhysics,
  kelvinComputeRawEnergy,
  kelvinUpdateFlowPaths,
  kelvinUpdateEffects
} from './kelvin-update.js';
import {
  solarSyncAfterPhysics,
  solarComputeRawEnergy,
  solarBuildUniformExtras,
  solarUpdateFlowPaths,
  solarUpdateEffects
} from './solar-update.js';
import { peltierComputeRawEnergy } from './peltier-update.js';
import { advancePeltierAir } from './peltier-air';
import { createPeltierPhysicsState, stepPeltierPhysics } from './peltier-plant';
import { mhdComputeRawEnergy } from './mhd-update.js';
import { advanceMhdTravel } from './mhd-parcels';
import { createMhdPhysicsState, stepMhdPhysics } from './mhd-plant';
import { KELVIN_CONSTANTS } from '../../../generated/physics-constants';
import { segOperator } from '../../seg-operator-state';
import { drawSegWebgpu } from './seg-render.js';
import { drawSolarGaugeWebgpu } from './solar-render.js';

const segPlugin: DevicePlugin = {
  ...catalogIdentity('seg'),
  description: 'Searl Effect Generator: literature-grounded 10/25/35 or Roschin–Godin 12-roller layouts with gap-derived proportions, pole-banded rollers, and RK4 flux lines.',
  defaults: DEVICE_CONFIG.seg,
  material: { baseColor: [0.85, 0.48, 0.25], glowColor: [0.0, 1.2, 0.6], emission: 1.8 }, // copper, green energy glow
  seedParticle: (rand) => {
    const theta = rand() * Math.PI * 2;
    const r = 2 + rand() * 4;
    return [r * Math.cos(theta), (rand() - 0.5) * 6, r * Math.sin(theta)];
  },
  getComputeSpeed: segGetComputeSpeed,
  mirrorPlant: (state) => segOperator.mirrorTo(state),
  updateDynamics: segUpdateDynamics,
  computeRawEnergy: segComputeRawEnergy,
  updateEffects: segUpdateEffects,
  wantsThermalHaze: true,
  drawWebgpu: drawSegWebgpu
};
registerDevice(segPlugin);

const heronPlugin: DevicePlugin = {
  ...catalogIdentity('heron'),
  description: "Heron's Fountain: Fluid dynamics with siphon-driven water jets. Particles simulate hydraulic pressure differentials.",
  defaults: DEVICE_CONFIG.heron,
  flowPathCount: 56,
  particleUniforms: (s) => [s.heronHead / Math.max(0.01, s.heronHeadMax), s.heronVExit / 8, 0, 0],
  needsPhysicsState: true,
  meshLayout: DEVICE_MESH_LAYOUTS.heron,
  syncAfterPhysics: heronSyncAfterPhysics,
  computeRawEnergy: heronComputeRawEnergy,
  updateFlowPaths: heronUpdateFlowPaths,
  updateEffects: heronUpdateEffects
};
registerDevice(heronPlugin);

const kelvinPlugin: DevicePlugin = {
  ...catalogIdentity('kelvin'),
  description: "Kelvin's Thunderstorm: Electrostatic induction with falling water droplets charging conductors.",
  defaults: DEVICE_CONFIG.kelvin,
  flowPathCount: 72,
  // posKelvin: the stand-in train reads the jet speed at the tips (m/s).
  particleUniforms: (s, { drive }) => [
    s.kelvinVoltageN,
    s.kelvinSparkTimer > 0 ? 1 : 0,
    KELVIN_CONSTANTS.JET_SPEED_MAX_MS * Math.min(1, Math.max(0, drive)),
    0
  ],
  needsPhysicsState: true,
  meshLayout: DEVICE_MESH_LAYOUTS.kelvin,
  syncAfterPhysics: kelvinSyncAfterPhysics,
  computeRawEnergy: kelvinComputeRawEnergy,
  updateFlowPaths: kelvinUpdateFlowPaths,
  updateEffects: kelvinUpdateEffects
};
registerDevice(kelvinPlugin);

const solarPlugin: DevicePlugin = {
  ...catalogIdentity('solar'),
  description: 'LEDs & Solar Cells: LEDs drain a battery while shining on solar panels that recharge it. Watch the charge level change.',
  defaults: DEVICE_CONFIG.solar,
  // Warm glow; its emission follows the battery (core-uniforms.ts).
  material: { glowColor: [1.0, 0.9, 0.4], emission: 1.2 },
  flowPathCount: 42,
  particleUniforms: (s) => [s.batteryCharge, 0, 0, 0],
  seedParticle: (rand) => {
    const ledCount = 6;
    const ledAngle = (Math.floor(rand() * ledCount) / ledCount) * Math.PI * 2;
    const ledRadius = 3.0;
    return [Math.cos(ledAngle) * ledRadius, 3.0 + rand() * 0.5, Math.sin(ledAngle) * ledRadius];
  },
  needsPhysicsState: true,
  meshLayout: DEVICE_MESH_LAYOUTS.solar,
  syncAfterPhysics: solarSyncAfterPhysics,
  computeRawEnergy: solarComputeRawEnergy,
  buildUniformExtras: solarBuildUniformExtras,
  updateFlowPaths: solarUpdateFlowPaths,
  updateEffects: solarUpdateEffects,
  drawWebgpuOverlay: drawSolarGaugeWebgpu
};
registerDevice(solarPlugin);

const peltierPlugin: DevicePlugin = {
  ...catalogIdentity('peltier'),
  description: 'Peltier cooler: a current pumps heat from the block to the sink through a resolved 1-D leg. Watch ΔT, heat pumped and COP; add a cold-side load or reverse the current with the setpoint sliders. WASM plant with `?wasmPhysics=1`; JS fallback otherwise.',
  defaults: DEVICE_CONFIG.peltier,
  // As for mhd: the default glow would wash out the temperature tint the
  // three bodies carry from the plant (peltier-draw.ts).
  material: { glowColor: [0.6, 0.6, 0.65], emission: 0.2 },
  // posPeltier: air-parcel drift beside the sink and beside the block.
  particleUniforms: (s, { time }) => {
    const [sink, block] = advancePeltierAir(s, time);
    return [sink, block, 0, 0];
  },
  seedParticle: () => [0, 0, 0],
  loadDraw: () => import('./peltier-draw'),
  needsPhysicsState: true,
  wasmSkipsJsPhysics: true,
  computeRawEnergy: peltierComputeRawEnergy,
  createPhysicsState: createPeltierPhysicsState,
  stepPhysics: stepPeltierPhysics,
  telemetrySchema: {
    peltierHotK: { label: 'Sink-side plate', unit: 'K', source: 'sim' },
    peltierColdK: { label: 'Load-side plate', unit: 'K', source: 'sim' },
    peltierDeltaT: { label: 'ΔT', unit: 'K', source: 'sim' },
    peltierVoltage: { label: 'Voltage', unit: 'V', source: 'sim' },
    peltierCurrent: { label: 'Current', unit: 'A', source: 'sim' },
    peltierPowerW: { label: 'Electrical input', unit: 'W', source: 'sim' },
    peltierCOP: { label: 'Cooling COP', unit: '', source: 'sim' },
    peltierQcW: { label: 'Heat pumped', unit: 'W', source: 'sim' },
    peltierQhW: { label: 'Heat rejected', unit: 'W', source: 'sim' }
  }
  // No generic haze ring: it sat at a fixed radius whatever was warm.
};
registerDevice(peltierPlugin);

const mhdPlugin: DevicePlugin = {
  ...catalogIdentity('mhd'),
  description: 'MHD Generator: Hartmann-channel flow with transverse B. Watch flow U, B-field, Hartmann number, and induced power. Particles advect along the duct with Lorentz swirl (`?wasmPhysics=1` for C++ plant).',
  defaults: DEVICE_CONFIG.mhd,
  // The default cyan glow at emission 2 floods every fragment; here it
  // would hide the pole colours and the timeline markers in the gap.
  material: { glowColor: [0.25, 0.55, 0.9], emission: 0.25 },
  // posMhd: centre-line transits (fractional) and the raw Hartmann number —
  // the profile is evaluated in the shader, not normalised here.
  particleUniforms: (s, { time }) => [
    advanceMhdTravel(s, time),
    Math.min(1, (s.mhdBFieldT ?? 0) / 1.0),
    Math.max(0, s.mhdHartmann ?? 0),
    0
  ],
  loadDraw: () => import('./mhd-draw'),
  needsPhysicsState: true,
  wasmSkipsJsPhysics: true,
  computeRawEnergy: mhdComputeRawEnergy,
  createPhysicsState: createMhdPhysicsState,
  stepPhysics: stepMhdPhysics,
  telemetrySchema: {
    mhdFlowU: { label: 'Flow U', unit: 'm/s', source: 'sim' },
    mhdBFieldT: { label: 'B-field', unit: 'T', source: 'sim' },
    mhdHartmann: { label: 'Hartmann', unit: '', source: 'sim' },
    mhdVoltage: { label: 'Voltage', unit: 'V', source: 'sim' },
    mhdCurrent: { label: 'Current', unit: 'A', source: 'sim' },
    mhdPowerW: { label: 'Power', unit: 'W', source: 'sim' }
  }
  // No thermal haze: this plant has no temperature, so nothing here shimmers.
};
registerDevice(mhdPlugin);
