/**
 * Onboard generators for the e-scooter bench — the extension point.
 *
 * Deck solar and the hub motor's own regen are part of the scooter itself
 * (e-scooter-plant.ts). Everything *extra* that can feed the 48 V bus lives
 * here as a `ScooterGenerator`: one row in `SCOOTER_GENERATORS`, picked by the
 * catalog setpoint `scooterGenerator` (its index). To add a generator, append
 * a row (index = its position, so append, never insert) and raise the
 * setpoint's `max` in physics/devices.json.
 *
 * A generator is honest about what it costs as well as what it gives: extra
 * mass, extra frontal area, the drag force it puts on the scooter, and — for
 * one that brakes — how much of the rider's brake demand it absorbs. The plant
 * charges every newton of that to the motor and the battery, so a generator
 * that harvests the scooter's own motion (the stem turbine) shows up as a net
 * loss, as it should.
 */

export interface ScooterGeneratorContext {
  /** Ground speed, m/s (≥ 0). */
  vMps: number;
  /** Plane irradiance on horizontal panels, W/m². */
  irradianceWm2: number;
  /** Rider brake demand still unmet after the hub regen, N (≥ 0). */
  brakeDemandN: number;
  /** Charge power the battery can still take this step, W (≥ 0). */
  chargeHeadroomW: number;
  /** Rider throttle, 0..1. */
  throttle: number;
  /** Battery state of charge, 0..1. */
  soc: number;
  /** Step, s. */
  dt: number;
}

export interface ScooterGeneratorOutput {
  /** Electrical power delivered to the bus, W (≥ 0). */
  busW: number;
  /** Extra resistive force on the scooter while it moves, N (≥ 0). */
  dragN: number;
  /** Share of the brake demand this generator absorbed, N (≥ 0). */
  brakeN: number;
  /** Heat it rejects (conversion loss), W (≥ 0). */
  lossW: number;
}

/** Per-generator memory the plant keeps on the physics state. */
export interface ScooterGeneratorMemory {
  /** Range extender running. */
  scooterIceOn?: boolean;
  /** Range-extender fuel burned this trip, g. */
  scooterFuelG?: number;
}

export interface ScooterGenerator {
  /** Stable key (share links and docs name it). */
  key: string;
  label: string;
  /** Added to the scooter + rider mass, kg. */
  extraMassKg: number;
  /** Added to the drag area Cd·A, m². */
  extraCdA: number;
  /** Still generates with the scooter parked and switched off (sunlight). */
  worksParked?: boolean;
  step(ctx: ScooterGeneratorContext, mem: ScooterGeneratorMemory): ScooterGeneratorOutput;
}

const NONE: ScooterGeneratorOutput = Object.freeze({ busW: 0, dragN: 0, brakeN: 0, lossW: 0 });
const AIR_DENSITY = 1.2;

/** Accessory canopy: more panel than the deck, at the price of frontal area. */
export const CANOPY = Object.freeze({ areaM2: 0.4, efficiency: 0.21, mpptEfficiency: 0.95 });

/** Stem turbine: actuator-disc numbers for a ≈ 0.1 induction factor. */
export const STEM_TURBINE = Object.freeze({ diameterM: 0.3, cp: 0.3, ct: 0.36, generatorEfficiency: 0.8 });

/** Trailing generator wheel that only drops onto the road under braking. */
export const REGEN_WHEEL = Object.freeze({ maxForceN: 60, efficiency: 0.75, minSpeedMps: 0.8 });

/** Handlebar crank generator turned by the rider while riding. */
export const PEDAL = Object.freeze({ riderW: 100, efficiency: 0.75 });

/** Small four-stroke genset, charge-sustaining between two SoC thresholds. */
export const RANGE_EXTENDER = Object.freeze({
  electricW: 500,
  /** Fuel → electricity, a small genset at its best point. */
  efficiency: 0.15,
  /** Petrol lower heating value, J/g. */
  lhvJPerG: 44000,
  socOn: 0.8,
  socOff: 0.9,
  massKg: 8
});

const GENERATORS: ScooterGenerator[] = [
  {
    key: 'none',
    label: 'Deck solar only',
    extraMassKg: 0,
    extraCdA: 0,
    // No extra generator.
    step: () => NONE
  },
  {
    key: 'canopy',
    label: 'Solar canopy',
    extraMassKg: 3,
    extraCdA: 0.15,
    worksParked: true,
    // Sunlight. 0.4 m² over the rider; the extra frontal area costs more than it gives above ≈ 15 km/h.
    step: (c) => {
      const dcW = c.irradianceWm2 * CANOPY.areaM2 * CANOPY.efficiency;
      const busW = Math.min(dcW * CANOPY.mpptEfficiency, Math.max(0, c.chargeHeadroomW));
      // Sunlight that is not converted is not counted as a bus loss.
      return { busW, dragN: 0, brakeN: 0, lossW: dcW - busW };
    }
  },
  {
    key: 'wind',
    label: 'Stem wind turbine',
    extraMassKg: 1.2,
    extraCdA: 0,
    // The scooter's own motion. Its drag costs the motor more than the turbine returns — a net loss while riding.
    step: (c) => {
      const area = Math.PI * (STEM_TURBINE.diameterM / 2) ** 2;
      const q = 0.5 * AIR_DENSITY * area * c.vMps * c.vMps;
      const shaftW = q * c.vMps * STEM_TURBINE.cp;
      // A full pack dumps the surplus into a load resistor; the drag stays.
      const busW = Math.min(shaftW * STEM_TURBINE.generatorEfficiency, Math.max(0, c.chargeHeadroomW));
      return { busW, dragN: q * STEM_TURBINE.ct, brakeN: 0, lossW: shaftW - busW };
    }
  },
  {
    key: 'regen-wheel',
    label: 'Dedicated regen wheel',
    extraMassKg: 2.5,
    extraCdA: 0,
    // Braking only. A trailing generator wheel that takes brake force the hub could not (current or speed limit) before the friction brake does.
    step: (c) => {
      if (c.brakeDemandN <= 0 || c.vMps < REGEN_WHEEL.minSpeedMps) return NONE;
      let brakeN = Math.min(c.brakeDemandN, REGEN_WHEEL.maxForceN);
      let busW = brakeN * c.vMps * REGEN_WHEEL.efficiency;
      if (busW > c.chargeHeadroomW) {
        busW = c.chargeHeadroomW;
        brakeN = busW / (c.vMps * REGEN_WHEEL.efficiency);
      }
      return { busW, dragN: 0, brakeN, lossW: brakeN * c.vMps - busW };
    }
  },
  {
    key: 'pedal',
    label: 'Human crank generator',
    extraMassKg: 2,
    extraCdA: 0,
    // The rider, at ≈ 100 W while riding — and ≈ 4× that in food energy.
    step: (c) => {
      if (c.vMps < 0.5) return NONE;
      const busW = PEDAL.riderW * PEDAL.efficiency;
      return { busW, dragN: 0, brakeN: 0, lossW: PEDAL.riderW - busW };
    }
  },
  {
    key: 'range-extender',
    label: 'Petrol range extender',
    extraMassKg: RANGE_EXTENDER.massKg,
    extraCdA: 0.02,
    // Petrol. 500 W on below 80 % SoC, off at 90 %; ≈ 15 % fuel → battery, the rest is exhaust heat.
    step: (c, mem) => {
      if (c.soc < RANGE_EXTENDER.socOn) mem.scooterIceOn = true;
      else if (c.soc >= RANGE_EXTENDER.socOff) mem.scooterIceOn = false;
      if (!mem.scooterIceOn) return NONE;
      const busW = Math.min(RANGE_EXTENDER.electricW, Math.max(0, c.chargeHeadroomW));
      const fuelW = busW / RANGE_EXTENDER.efficiency;
      mem.scooterFuelG = (mem.scooterFuelG ?? 0) + (fuelW * c.dt) / RANGE_EXTENDER.lhvJPerG;
      return { busW, dragN: 0, brakeN: 0, lossW: fuelW - busW };
    }
  }
];

export const SCOOTER_GENERATORS: readonly ScooterGenerator[] = Object.freeze(GENERATORS);

/** The generator for a setpoint value (rounded, clamped; NaN → none). */
export function scooterGeneratorAt(index: number | null | undefined): ScooterGenerator {
  const i = typeof index === 'number' && Number.isFinite(index) ? Math.round(index) : 0;
  return SCOOTER_GENERATORS[Math.max(0, Math.min(SCOOTER_GENERATORS.length - 1, i))];
}

/** Index of a generator key in SCOOTER_GENERATORS (0 when unknown). */
export function scooterGeneratorIndex(key: string): number {
  return Math.max(0, SCOOTER_GENERATORS.findIndex((g) => g.key === key));
}
