/**
 * The hub's side of the home AC bus (ADR-0023): the home bench's link state, its
 * ledger, and what its battery holds. The balance itself is the plant's
 * (devices/quanta/home-solar.ts), which reads every port the catalog declares.
 */
import { field, ledgerKey, ledgerPairs, loadPorts, setField } from '../devices/ac-ports';
import { BATTERY_ETA, HOME_SOLAR } from '../devices/quanta/home-solar';
import { homeLinkState } from '../renderers/shared/home-mobility-state';
import type { DevicePhysicsState } from '../renderers/shared/device-physics';

/** Energy in the home battery, kWh. */
export function homeStoredKwh(s: Partial<DevicePhysicsState>): number {
  return ((s.homeSolarSoc ?? 0) * HOME_SOLAR.batteryCapacityWh) / 1000;
}

/** Total booked from `source` to every sink in `sinks`, kWh. */
export function bookedKwh(s: Partial<DevicePhysicsState>, source: string, sinks: readonly string[]): number {
  return sinks.reduce((sum, sink) => sum + field(s, ledgerKey(source, sink)), 0);
}

/** What the home battery's one-way efficiencies cost since the ledger started, kWh. */
export function homeBatteryLossKwh(s: Partial<DevicePhysicsState>): number {
  const given = bookedKwh(s, 'Battery', ['House', ...loadPorts().map((p) => p.ledger)]);
  const taken = ledgerPairs().reduce((sum, [from, to]) => (to === 'Battery' ? sum + field(s, ledgerKey(from, to)) : sum), 0);
  return taken * (1 - BATTERY_ETA) + given * (1 / BATTERY_ETA - 1);
}

/** Link an isolated home bench. The bus sets the clock. */
export function joinHub(hub: DevicePhysicsState): void {
  Object.assign(hub, homeLinkState());
}

/** Hand it back to its own day. */
export function leaveHub(hub: DevicePhysicsState): void {
  hub.homeSolarSkySetpoint = null;
}

export function clearHubLedger(hub: DevicePhysicsState): void {
  for (const [source, sink] of ledgerPairs()) setField(hub, ledgerKey(source, sink), 0);
  hub.homeLedgerStartKwh = homeStoredKwh(hub);
}
