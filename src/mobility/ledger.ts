/**
 * The bus's books as a list of flows (ADR-0023) — what the Sankey draws and its
 * table spells out. Pure: every number comes from the plants' ledger keys, so a
 * rewound or shared day shows its own. The house's rows follow the catalog's
 * `acPort` blocks: one per source → sink pair.
 */
import { AC_HUB, AC_MEMBERS, field, ledgerKey, loadPorts, sourcePorts } from '../devices/ac-ports';
import { scooterStoredKwh } from '../devices/quanta/e-scooter-plant';
import type { DevicePhysicsState } from '../renderers/shared/device-physics';
import { bookedKwh, homeBatteryLossKwh, homeStoredKwh } from './home-hub';
import { CHARGER, SCOOTER_ID, type MobilityPair } from './network';

/** Whose energy it was: this is what the colour encodes, on both diagrams. */
export type EnergySource = 'solar' | 'grid' | 'home' | 'scooter' | 'other';

/** The colour of a generator on the bus, by its ledger name. */
const GENERATION_SOURCE: Readonly<Record<string, EnergySource>> = { Pv: 'solar' };

/** Something the bus can draw on. */
export interface Supply {
  /** Its name in the ledger keys. */
  ledger: string;
  label: string;
  source: EnergySource;
}

/** The generators in catalog order, the hub's own first. */
export const generators = (): Supply[] => [AC_HUB, ...sourcePorts()].map((p) => ({
  ledger: p.ledger, label: p.label, source: GENERATION_SOURCE[p.ledger] ?? 'other'
}));

/** Everything that can feed a load: the generators, then the battery, then the grid. */
export const supplies = (): Supply[] => [
  ...generators(),
  { ledger: 'Battery', label: 'Home battery', source: 'home' },
  { ledger: 'Grid', label: 'Grid', source: 'grid' }
];

/** Flow id of a source → sink pair: `pvHouse`. */
export const flowId = (source: string, sink: string): string => source[0].toLowerCase() + source.slice(1) + sink;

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
  /** Simulated hours since the bus was linked (moves backwards only on a rewind). */
  simHours: number;
  /** Changes whenever the books are restarted. */
  epoch: string;
  km: number;
  /** What the charger drew from the house, kWh (AC). */
  chargerWallKwh: number;
  house: LedgerFlow[];
  scooter: LedgerFlow[];
}

/** One row per source → sink pair, then the battery's own balance. */
function houseFlows(home: DevicePhysicsState): LedgerFlow[] {
  const loads = loadPorts();
  const row = ({ ledger, label, source }: Supply, sink: string, to: string): LedgerFlow =>
    ({ id: flowId(ledger, sink), label: `${label} → ${to}`, source, kwh: field(home, ledgerKey(ledger, sink)) });
  const toLoads = (s: Supply): LedgerFlow[] => loads.map((p) => row(s, p.ledger, p.label.toLowerCase()));
  const made = generators();
  const charged = made.reduce((sum, s) => sum + field(home, ledgerKey(s.ledger, 'Battery')), 0);
  const given = bookedKwh(home, 'Battery', ['House', ...loads.map((p) => p.ledger)]);
  const loss = homeBatteryLossKwh(home);
  const stored = homeStoredKwh(home) - field(home, 'homeLedgerStartKwh');
  return [
    ...made.flatMap((s) => [
      row(s, 'House', 'house'), row(s, 'Battery', 'home battery'), ...toLoads(s), row(s, 'Grid', 'grid (exported)')
    ]),
    ...supplies().slice(made.length).flatMap((s) => [row(s, 'House', 'house'), ...toLoads(s)]),
    { id: 'homeLoss', label: 'Lost in the home battery', source: 'other', kwh: loss, note: true },
    { id: 'homeStored', label: 'Change in the home battery', source: 'home', kwh: stored, note: true },
    { id: 'homeResidual', label: 'Unaccounted for (numerical error)', source: 'other', kwh: charged - given - loss - stored, note: true }
  ];
}

export function mobilityLedger({ home, scooter }: MobilityPair): MobilityLedger {
  const name = AC_MEMBERS.find((p) => p.device === SCOOTER_ID)!.ledger;
  const s = (key: string): number => field(scooter, `scooterLedger${key}Kwh`);
  const packStored = scooterStoredKwh(scooter) - s('Start');
  const via = supplies().map((from) => ({ ...from, kwh: field(home, ledgerKey(from.ledger, name)) }));
  const wall = via.reduce((sum, f) => sum + f.kwh, 0);

  return {
    simHours: field(home, 'homeSolarDay') * 24 + field(home, 'homeSolarHour'),
    epoch: `${field(home, 'homeLedgerStartKwh')}/${s('Start')}`,
    km: field(scooter, 'scooterLedgerKm'),
    chargerWallKwh: wall,
    house: houseFlows(home),
    scooter: [
      ...via.map(({ ledger, label, source, kwh }) =>
        ({ id: `via${ledger}`, label: `${label}, by charger → scooter`, source, kwh: kwh * CHARGER.efficiency })),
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
