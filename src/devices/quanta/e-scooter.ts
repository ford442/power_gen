/**
 * E-scooter — onboard generation and energy management as a bench.
 *
 * A commuter scooter seen side-on: hub motor in the rear wheel, a 13s4p NMC
 * pack under the deck, a solar panel on the deck, the controller between them,
 * and one optional extra generator (canopy, stem turbine, regen wheel, crank,
 * range extender). The plant is e-scooter-plant.ts; the generators are
 * e-scooter-generators.ts (the extension point); the drawing is
 * e-scooter-draw.ts, fetched on first draw. This file is the registration.
 *
 * Energy packets (particles) ride four pipes: deck → controller, generator →
 * controller, controller ↔ battery (+ charging), controller ↔ hub (+ motoring;
 * under regen they peel off the rear tyre, spiral into the hub and run back).
 * Shader index: physics/devices.json (codegen) — do not hardcode.
 */

import type { DevicePlugin } from '../types';
import { catalogIdentity } from '../../../generated/device-catalog';
import { createScooterPhysicsState, scooterParticleUniforms, stepScooterPhysics } from './e-scooter-plant';

export { SCOOTER, createScooterPhysicsState, scooterParticleUniforms, stepScooterPhysics } from './e-scooter-plant';

export const SCOOTER_REFERENCES = [
  { title: 'Electric Motor Drives: Modeling, Analysis, and Control', authors: 'R. Krishnan', year: 2001, note: 'BLDC as a DC equivalent: back-EMF k_e·ω, torque k_t·I; maximum generated power at I = k_e·ω / 2R' },
  { title: 'Bicycling Science', authors: 'D. G. Wilson & T. Schmidt', year: 2020, note: 'Rolling resistance, aero drag and human power for small vehicles' },
  { title: 'Wind Energy Explained', authors: 'Manwell, McGowan & Rogers', year: 2009, note: 'Actuator disc: Cp = 4a(1−a)², Ct = 4a(1−a) — why a turbine on a moving vehicle is a net loss' }
];

const scooterComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance) => {
  return instance.physicsState?.energyLevel ?? instance.energyLevel;
};

export const scooterPlugin: DevicePlugin = {
  ...catalogIdentity('e-scooter'),
  description: 'E-Scooter Energy System: a commuter scooter with a regenerating hub motor, a 48 V NMC pack and deck solar. The brake lever first turns the hub into a generator — limited by its current, the pack\'s charge current, a full pack, and low speed — then the friction disc heats. Rider slider: throttle (+) / brake (−); Auto rides a 60 s loop at up to drive × 25 km/h. Extra generator: canopy, stem turbine (a net loss while riding), regen wheel, crank or range extender. Real-time energy model, not a design tool; JS plant only.',
  controlsPanelId: 'e-scooter-controls',
  particleUniforms: scooterParticleUniforms,
  loadDraw: () => import('./e-scooter-draw'),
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
    scooterRegenEff: { label: 'Braking energy recovered', unit: '', source: 'sim' },
    // Linked to the home bench (ADR-0023); 0 while isolated.
    scooterChargerW: { label: 'Charger output (DC)', unit: 'W', source: 'sim' },
    scooterTripMode: { label: 'Trip: 0 home, 1 out, 2 away, 3 back', unit: '', source: 'sim' },
    scooterRouteM: { label: 'Distance from home', unit: 'm', source: 'sim' },
    scooterLedgerChargerKwh: { label: 'Charger into the pack', unit: 'kWh', source: 'sim' },
    scooterLedgerDeckKwh: { label: 'Deck solar, total', unit: 'kWh', source: 'sim' },
    scooterLedgerGeneratorKwh: { label: 'Extra generator, total', unit: 'kWh', source: 'sim' },
    scooterLedgerRegenKwh: { label: 'Regen, total', unit: 'kWh', source: 'sim' },
    scooterLedgerRoadKwh: { label: 'Rolling and air drag, total', unit: 'kWh', source: 'sim' },
    scooterLedgerHeatKwh: { label: 'Heat, total', unit: 'kWh', source: 'sim' },
    scooterLedgerKm: { label: 'Commuted', unit: 'km', source: 'sim' },
    scooterChallenge: { label: 'Commute challenge: 1 running, 2 won, 3 lost', unit: '', source: 'sim' }
  },
  createPhysicsState: createScooterPhysicsState,
  stepPhysics: stepScooterPhysics,
  computeRawEnergy: scooterComputeRawEnergy,
  wantsThermalHaze: false
};
