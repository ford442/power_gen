/**
 * The home AC bus as the hub's plant sees it (ADR-0023): which benches may be
 * on it, their power this step, and the ledger key of each source → sink pair.
 * The rows are the catalog's `acPort` blocks (generated/ac-ports.ts); nothing
 * here knows a bench by id. The bus that links them is src/mobility/.
 */
import { AC_HUB, AC_MEMBERS, type AcPortDecl } from '../../generated/ac-ports';
import type { DevicePhysicsState } from '../renderers/shared/device-physics';

export { AC_HUB, AC_MEMBERS, type AcPortDecl };

/** Codegen has checked that every key a port names is a field of the plant that holds it. */
const fields = (s: Partial<DevicePhysicsState>): Record<string, unknown> => s as Record<string, unknown>;

/** A field as a finite number, else 0. */
export function field(s: Partial<DevicePhysicsState>, key: string): number {
  const v = fields(s)[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function setField(s: Partial<DevicePhysicsState>, key: string, value: number | null): void {
  fields(s)[key] = value;
}

export const sourcePorts = (): AcPortDecl[] => AC_MEMBERS.filter((p) => p.role === 'source');
export const loadPorts = (): AcPortDecl[] => AC_MEMBERS.filter((p) => p.role === 'load');

/** Size of a port's AC power on the hub, W. Its sign is the port's role. */
export const portW = (hub: Partial<DevicePhysicsState>, port: AcPortDecl): number =>
  (port.hubKey ? Math.max(0, field(hub, port.hubKey)) : 0);

/** The hub's running total for one source → sink pair, kWh. */
export const ledgerKey = (source: string, sink: string): string => `homeLedger${source}${sink}Kwh`;

/** Every source → sink pair the hub books, in ledger order. */
export function ledgerPairs(): (readonly [source: string, sink: string])[] {
  const loads = loadPorts().map((p) => p.ledger);
  const generation = [AC_HUB, ...sourcePorts()].map((p) => p.ledger);
  return [
    ...generation.flatMap((s) => ['House', 'Battery', 'Grid', ...loads].map((k) => [s, k] as const)),
    ...['Battery', 'Grid'].flatMap((s) => ['House', ...loads].map((k) => [s, k] as const))
  ];
}
