/**
 * SEG catalog telemetry keys → the operator telemetry field each one reads.
 * Apart from readers.ts so the timeline (src/timeline/) can name SEG values
 * without pulling in the knob and field-probe modules.
 */
import { SEG_SPEC } from '../seg-operator-state';
import type { SegOperatorTelemetry } from '../telemetry/types';

export const SEG_READERS: Record<string, (t: SegOperatorTelemetry) => number> = {
  rpm: (t) => t.rpmInner,
  omega: (t) => t.segOmega,
  corona: (t) => t.corona,
  voltage: (t) => t.voltage,
  current: (t) => t.current,
  power: (t) => t.power,
  fieldSim: (t) => t.fieldSim,
  // Same surface-density scaling the hub uses for avgEnergyDensity.
  energyDensity: (t) => SEG_SPEC.ENERGY_DENSITY_SURFACE_JM3 * Math.min(1, Math.max(0, t.segOmega))
};
