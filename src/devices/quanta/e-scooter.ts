/**
 * E-scooter — onboard generation and energy management as a bench.
 *
 * A commuter scooter seen side-on: hub motor in the rear wheel, a 13s4p NMC
 * pack under the deck, a solar panel on the deck, the controller between them,
 * and one optional extra generator (canopy, stem turbine, regen wheel, crank,
 * range extender). The plant is e-scooter-plant.ts; the generators are
 * e-scooter-generators.ts (the extension point). This file draws it.
 *
 * Energy packets (particles) ride four pipes: deck → controller, generator →
 * controller, controller ↔ battery (+ charging), controller ↔ hub (+ motoring;
 * under regen they peel off the rear tyre, spiral into the hub and run back).
 * Shader index: physics/devices.json (codegen) — do not hardcode.
 */


import type { InstanceArray } from '../../device-mesh-layouts';
import { packInstance } from '../../device-mesh-layouts';
import { MATERIAL_LAB_BASE } from '../material-roles';
import { writeMeshCylinders } from '../update-helpers';
import type { DevicePlugin } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { catalogIdentity } from '../../../generated/device-catalog';
import { createScooterPhysicsState, stepScooterPhysics } from './e-scooter-plant';
import { SCOOTER_SCENE, scooterPacketPosition, scooterParticleUniforms } from './e-scooter-paths';

export { SCOOTER, createScooterPhysicsState, stepScooterPhysics } from './e-scooter-plant';
export { SCOOTER_PIPES, SCOOTER_SCENE, scooterPacketPosition, scooterParticleUniforms } from './e-scooter-paths';

type MeshModule = typeof import('./e-scooter-mesh');

/** The mesh module once fetched; until then the bench draws only its pad. */
let meshModule: MeshModule | null = null;
let meshLoading: Promise<void> | null = null;

/** Fetch the mesh chunk (once). Resolves when `scooterMeshFromState` is ready. */
export function loadScooterMesh(): Promise<void> {
  meshLoading ??= import('./e-scooter-mesh').then((m) => {
    meshModule = m;
  });
  return meshLoading;
}

const PLACEHOLDER: InstanceArray = [packInstance([0, -0.6, 0], MATERIAL_LAB_BASE, [0, 0, 0, 1], [0.2, 0.22, 0.24], 0.02)];

function meshFromState(s: Partial<DevicePhysicsState> | null | undefined, time: number): { cylinders: () => InstanceArray } {
  if (meshModule) return meshModule.scooterMeshFromState(s, time);
  return { cylinders: () => PLACEHOLDER };
}

export const SCOOTER_REFERENCES = [
  { title: 'Electric Motor Drives: Modeling, Analysis, and Control', authors: 'R. Krishnan', year: 2001, note: 'BLDC as a DC equivalent: back-EMF k_e·ω, torque k_t·I; maximum generated power at I = k_e·ω / 2R' },
  { title: 'Bicycling Science', authors: 'D. G. Wilson & T. Schmidt', year: 2020, note: 'Rolling resistance, aero drag and human power for small vehicles' },
  { title: 'Wind Energy Explained', authors: 'Manwell, McGowan & Rogers', year: 2009, note: 'Actuator disc: Cp = 4a(1−a)², Ct = 4a(1−a) — why a turbine on a moving vehicle is a net loss' }
];

let meshClock = 0;

const scooterUpdateMesh: NonNullable<DevicePlugin['updateMesh']> = (instance) => {
  meshClock = typeof performance !== 'undefined' ? performance.now() / 1000 : meshClock + 1 / 60;
  if (!meshModule) {
    // Boot-optional drawing code: the pad stands in until the chunk lands (one
    // or two frames); the instance buffer grows when the full mesh arrives.
    loadScooterMesh().catch((err: unknown) => console.error('[e-scooter] mesh chunk failed to load', err));
  }
  writeMeshCylinders(instance, meshFromState(instance.physicsState, meshClock));
};

const scooterComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance) => {
  return instance.physicsState?.energyLevel ?? instance.energyLevel;
};

/** CPU packets along the pipes, plus sparks off a working friction disc. */
const scooterUpdateEffects: NonNullable<DevicePlugin['updateEffects']> = (instance, ctx) => {
  const { budget, pushParticle, time } = ctx;
  const st: Partial<DevicePhysicsState> = instance.physicsState ?? {};
  const flows = scooterParticleUniforms(st);
  const count = Math.floor(budget * 0.35);
  for (let k = 0; k < count; k++) {
    const pos = scooterPacketPosition(k, (k * 0.618) % 1, time, flows);
    if (pos) pushParticle(pos[0], pos[1], pos[2], 2.0 + Math.random());
  }
  const sparks = Math.floor(Math.min(budget * 0.15, (st.scooterBrakeHeatW ?? 0) / 20));
  const h = SCOOTER_SCENE.frontHub;
  for (let k = 0; k < sparks; k++) {
    // Thrown back and down off the disc's trailing edge.
    const th = -Math.PI * (0.55 + 0.35 * Math.random());
    const r = 2.2 + Math.random() * 3;
    pushParticle(h[0] + r * Math.cos(th), h[1] + r * Math.sin(th), 1.6, 1.5 + Math.random() * 2);
  }
  return true;
};

export const scooterPlugin: DevicePlugin = {
  ...catalogIdentity('e-scooter'),
  needsPhysicsState: true,
  defaults: {
    particleCount: 2400,
    color: [0.4, 0.95, 0.6],
    cameraOffset: [0, 16, 64]
  },
  references: SCOOTER_REFERENCES,
  telemetrySchema: {
    scooterSpeedKmh: { label: 'Speed', unit: 'km/h', source: 'sim' },
    scooterSoc: { label: 'Battery SoC', unit: '%', source: 'sim' },
    scooterBatteryV: { label: 'Pack voltage', unit: 'V', source: 'sim' },
    scooterBatteryA: { label: 'Pack current (+ charging)', unit: 'A', source: 'sim' },
    scooterBatteryTempC: { label: 'Pack temperature', unit: '°C', source: 'sim' },
    scooterMotorW: { label: 'Hub power (+ motoring)', unit: 'W', source: 'sim' },
    scooterRegenW: { label: 'Regen power', unit: 'W', source: 'sim' },
    scooterSolarW: { label: 'Deck solar', unit: 'W', source: 'sim' },
    scooterAuxW: { label: 'Extra generator', unit: 'W', source: 'sim' },
    scooterBrakeHeatW: { label: 'Friction brake heat', unit: 'W', source: 'sim' },
    scooterRecoveredWh: { label: 'Recovered this trip', unit: 'Wh', source: 'sim' },
    scooterWhPerKm: { label: 'Consumption', unit: 'Wh/km', source: 'sim' },
    scooterRegenEff: { label: 'Braking energy recovered', unit: '', source: 'sim' }
  },
  meshLayout: {
    cylinders: () => meshFromState(null, 0).cylinders()
  },
  createPhysicsState: createScooterPhysicsState,
  stepPhysics: stepScooterPhysics,
  updateMesh: scooterUpdateMesh,
  computeRawEnergy: scooterComputeRawEnergy,
  updateEffects: scooterUpdateEffects,
  wantsThermalHaze: false
};
