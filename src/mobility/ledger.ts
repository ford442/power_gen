/**
 * The linked pair's books as a list of flows (ADR-0023) — what the Sankey
 * draws and its table spells out. Pure: every number comes from the two
 * plants' ledger keys, so a rewound or shared day shows its own.
 */
import { scooterStoredKwh } from '../devices/quanta/e-scooter-plant';
import type { DevicePhysicsState } from '../renderers/shared/device-physics';
import { CHARGER, homeBatteryLossKwh, homeStoredKwh, type MobilityPair } from './network';

/** Whose energy it was: this is what the colour encodes, on both diagrams. */
export type EnergySource = 'solar' | 'grid' | 'home' | 'scooter' | 'other';

export interface LedgerFlow {
  id: string;
  /** For the table and the hover line: "Solar → house". */
  label: string;
  source: EnergySource;
  kwh: number;
  /** Not a flow between two boxes: a loss, a change in store or the bookkeeping error. */
  note?: true;
}

export interface MobilityLedger {
  /** Simulated hours since the pair was linked (moves backwards only on a rewind). */
  simHours: number;
  /** Changes whenever the books are restarted. */
  epoch: string;
  km: number;
  house: LedgerFlow[];
  scooter: LedgerFlow[];
}

const kwh = (s: DevicePhysicsState, key: keyof DevicePhysicsState): number => {
  const v = s[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
};

export function mobilityLedger({ home, scooter }: MobilityPair): MobilityLedger {
  const h = (key: string): number => kwh(home, `homeLedger${key}Kwh` as keyof DevicePhysicsState);
  const s = (key: string): number => kwh(scooter, `scooterLedger${key}Kwh` as keyof DevicePhysicsState);
  const homeLoss = homeBatteryLossKwh(home);
  const homeStored = homeStoredKwh(home) - h('Start');
  const packStored = scooterStoredKwh(scooter) - s('Start');
  const wall = h('PvScooter') + h('BatteryScooter') + h('GridScooter');

  return {
    simHours: kwh(home, 'homeSolarDay') * 24 + kwh(home, 'homeSolarHour'),
    epoch: `${h('Start')}/${s('Start')}`,
    km: kwh(scooter, 'scooterLedgerKm'),
    house: [
      { id: 'pvHouse', label: 'Solar → house', source: 'solar', kwh: h('PvHouse') },
      { id: 'pvBattery', label: 'Solar → home battery', source: 'solar', kwh: h('PvBattery') },
      { id: 'pvScooter', label: 'Solar → scooter', source: 'solar', kwh: h('PvScooter') },
      { id: 'pvGrid', label: 'Solar → grid (exported)', source: 'solar', kwh: h('PvGrid') },
      { id: 'batteryHouse', label: 'Home battery → house', source: 'home', kwh: h('BatteryHouse') },
      { id: 'batteryScooter', label: 'Home battery → scooter', source: 'home', kwh: h('BatteryScooter') },
      { id: 'gridHouse', label: 'Grid → house', source: 'grid', kwh: h('GridHouse') },
      { id: 'gridScooter', label: 'Grid → scooter', source: 'grid', kwh: h('GridScooter') },
      { id: 'homeLoss', label: 'Lost in the home battery', source: 'other', kwh: homeLoss, note: true },
      { id: 'homeStored', label: 'Change in the home battery', source: 'home', kwh: homeStored, note: true },
      {
        id: 'homeResidual',
        label: 'Unaccounted for (numerical error)',
        source: 'other',
        kwh: h('PvBattery') - h('BatteryHouse') - h('BatteryScooter') - homeLoss - homeStored,
        note: true
      }
    ],
    scooter: [
      { id: 'viaPv', label: 'Solar, by charger → scooter', source: 'solar', kwh: h('PvScooter') * CHARGER.efficiency },
      { id: 'viaBattery', label: 'Home battery, by charger → scooter', source: 'home', kwh: h('BatteryScooter') * CHARGER.efficiency },
      { id: 'viaGrid', label: 'Grid, by charger → scooter', source: 'grid', kwh: h('GridScooter') * CHARGER.efficiency },
      { id: 'deck', label: 'Deck solar → scooter', source: 'solar', kwh: s('Deck') },
      { id: 'generator', label: 'Extra generator → scooter', source: 'other', kwh: s('Generator') },
      { id: 'packOut', label: 'Scooter battery → scooter (drawn down)', source: 'scooter', kwh: Math.max(0, -packStored) },
      { id: 'road', label: 'Scooter → road and air', source: 'scooter', kwh: s('Road') },
      { id: 'heat', label: 'Scooter → heat', source: 'scooter', kwh: s('Heat') },
      { id: 'packIn', label: 'Scooter → its battery (filled up)', source: 'scooter', kwh: Math.max(0, packStored) },
      { id: 'regen', label: 'Regen → scooter (returned when braking)', source: 'scooter', kwh: s('Regen') },
      { id: 'chargerLoss', label: 'Lost in the charger', source: 'other', kwh: wall * (1 - CHARGER.efficiency), note: true },
      {
        id: 'scooterResidual',
        label: 'Unaccounted for (numerical error)',
        source: 'other',
        kwh: s('Charger') + s('Deck') + s('Generator') - s('Road') - s('Heat') - packStored,
        note: true
      }
    ]
  };
}

/**
 * Mean power of every flow between two readings of the same books, W — or null
 * when they are not two moments of one run (a rewind, a restart, no time passed).
 */
export function ledgerPower(before: MobilityLedger | null, now: MobilityLedger): Map<string, number> | null {
  if (!before || before.epoch !== now.epoch) return null;
  const hours = now.simHours - before.simHours;
  if (!(hours > 1e-9)) return null;
  const was = new Map([...before.house, ...before.scooter].map((f) => [f.id, f.kwh]));
  const out = new Map([...now.house, ...now.scooter].map((f) => [f.id, ((f.kwh - (was.get(f.id) ?? 0)) * 1000) / hours]));
  // The battery change is one signed store, shown as two flows: split its rate, not each running total's.
  const net = (out.get('packIn') ?? 0) - (out.get('packOut') ?? 0);
  out.set('packIn', Math.max(0, net));
  out.set('packOut', Math.max(0, -net));
  return out;
}
