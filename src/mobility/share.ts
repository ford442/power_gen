/**
 * The linked pair's running day as one short string — the LabConfig field
 * `homeMobilityState` (ADR-0023), so a `#lab2=` link reopens on the same hour,
 * charge, leg and ledger. Values are rounded (0.001 % of charge, 1 mWh); a
 * plant snapshot is the exact copy. The commute sliders travel as setpoints.
 *
 *   hm1;<home-solar values, comma-separated>;<e-scooter values>
 *
 * The lists are the wire format: links already shared are read by position, so
 * they are written out here rather than taken from the bus's ledger, and a row is
 * never inserted. A bench that joins the bus later adds a part of its own.
 *
 * Untrusted input: every value is parsed as a number and clamped to its range;
 * an empty one is null (nullable keys) or left as it is.
 */
import type { DevicePhysicsState } from '../renderers/shared/device-physics';
import { COMMUTE } from '../devices/quanta/commute-route';
import { HOME_SOLAR } from '../devices/quanta/home-solar';
import { SCOOTER_LEDGER_KEYS } from '../devices/quanta/e-scooter-plant';

const VERSION = 'hm1';
/** Two legs a day for years: a bound for hand-edited links, not a limit anyone meets. */
const KWH_MAX = 1e5;

interface Slot {
  key: keyof DevicePhysicsState;
  digits: number;
  min: number;
  max: number;
  type?: 'bool' | 'nullable';
}

const kwh = (key: keyof DevicePhysicsState): Slot => ({ key, digits: 6, min: -KWH_MAX, max: KWH_MAX });
const bool = (key: keyof DevicePhysicsState): Slot => ({ key, digits: 0, min: 0, max: 1, type: 'bool' });

const HOME_SLOTS: readonly Slot[] = [
  { key: 'homeSolarHour', digits: 5, min: 0, max: 23.99999 },
  { key: 'homeSolarDay', digits: 0, min: 0, max: 9999 },
  { key: 'homeSolarSoc', digits: 7, min: HOME_SOLAR.socMin, max: HOME_SOLAR.socMax },
  { key: 'homeSolarYieldKwh', digits: 4, min: 0, max: 1000 },
  { key: 'homeSolarSkySetpoint', digits: 3, min: 0, max: 1, type: 'nullable' },
  kwh('homeLedgerStartKwh'),
  kwh('homeLedgerPvHouseKwh'),
  kwh('homeLedgerPvBatteryKwh'),
  kwh('homeLedgerPvGridKwh'),
  kwh('homeLedgerPvScooterKwh'),
  kwh('homeLedgerBatteryHouseKwh'),
  kwh('homeLedgerBatteryScooterKwh'),
  kwh('homeLedgerGridHouseKwh'),
  kwh('homeLedgerGridScooterKwh')
];

const SCOOTER_SLOTS: readonly Slot[] = [
  { key: 'scooterSoc', digits: 7, min: 0, max: 1 },
  { key: 'scooterSpeedMps', digits: 3, min: 0, max: 15 },
  { key: 'scooterTripMode', digits: 0, min: 0, max: 3 },
  { key: 'scooterRouteM', digits: 2, min: 0, max: COMMUTE.legM },
  { key: 'scooterDwellS', digits: 1, min: 0, max: COMMUTE.dwellS },
  bool('scooterPlugged'),
  bool('scooterChargeNow'),
  bool('scooterSchedule'),
  { key: 'scooterLastOutDay', digits: 0, min: -1, max: 9999 },
  { key: 'scooterChallenge', digits: 0, min: 0, max: 3 },
  { key: 'scooterFuelG', digits: 2, min: 0, max: 1e6 },
  { key: 'scooterDistanceM', digits: 0, min: 0, max: 1e9 },
  { key: 'scooterNetWh', digits: 3, min: -1e6, max: 1e6 },
  { key: 'scooterRecoveredWh', digits: 3, min: 0, max: 1e6 },
  { key: 'scooterBrakeJ', digits: 0, min: 0, max: 1e10 },
  { key: 'scooterLedgerKm', digits: 4, min: 0, max: 1e6 },
  kwh('scooterLedgerStartKwh'),
  ...SCOOTER_LEDGER_KEYS.map(kwh)
];

function encode(state: DevicePhysicsState, slots: readonly Slot[]): string {
  return slots.map(({ key, digits }) => {
    const v = Number(state[key] ?? NaN);
    return Number.isFinite(v) ? String(+v.toFixed(digits)) : '';
  }).join(',');
}

export function encodeMobility({ home, scooter }: { home: DevicePhysicsState; scooter: DevicePhysicsState }): string {
  return `${VERSION};${encode(home, HOME_SLOTS)};${encode(scooter, SCOOTER_SLOTS)}`;
}

function decode(text: string, slots: readonly Slot[]): Record<string, unknown> | null {
  const parts = text.split(',');
  if (parts.length !== slots.length) return null;
  const out: Record<string, unknown> = {};
  for (const [i, { key, min, max, type }] of slots.entries()) {
    if (parts[i] === '') {
      if (type === 'nullable') out[key] = null;
      continue;
    }
    const v = Number(parts[i]);
    if (!Number.isFinite(v)) return null;
    const clamped = Math.max(min, Math.min(max, v));
    out[key] = type === 'bool' ? clamped >= 0.5 : clamped;
  }
  // An index, whatever a hand-edited link says.
  for (const key of ['scooterTripMode', 'scooterChallenge', 'scooterLastOutDay', 'homeSolarDay']) {
    if (typeof out[key] === 'number') out[key] = Math.round(out[key] as number);
  }
  return out;
}

/** Both plants' values, or null when `text` is not a state this build wrote. */
export function decodeMobility(text: unknown): { home: Record<string, unknown>; scooter: Record<string, unknown> } | null {
  if (typeof text !== 'string') return null;
  const [version, h, s, ...rest] = text.split(';');
  if (version !== VERSION || h === undefined || s === undefined || rest.length) return null;
  const home = decode(h, HOME_SLOTS);
  const scooter = decode(s, SCOOTER_SLOTS);
  return home && scooter && { home, scooter };
}
