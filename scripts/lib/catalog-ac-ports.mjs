/**
 * catalog-ac-ports.mjs — the `acPort` half of codegen-device-catalog
 * (ADR-0023, "Amendment: a bus of N members").
 *
 * A bench that can join the home AC bus (`?homeMobility=1`) says so in
 * physics/devices.json:
 *
 *   "acPort": {
 *     "role": "load",                   "hub" | "source" | "load"
 *     "clockKey": "scooterClockScale",  its nullable clock scale (null = not linked)
 *     "hubKey": "homeSolarScooterW",    where the hub keeps this port's watts
 *     "ledger": "Scooter",              its name in the hub's ledger keys
 *     "label": "Scooter",               its name in the ledger table
 *     "box": "Scooter charger"          its box in the Sankey (default: label)
 *   }
 *
 * The role is the sign: a port's power is + into the bus for a source and − out
 * of it for a load, and the hub field holds the size, never negative. There is
 * one hub, the bench whose battery and grid connection balance the bus; its own
 * generation is a source under its `ledger` name and it needs no `hubKey`.
 *
 * Every source → sink pair is a running total on the hub,
 * `homeLedger<Source><Sink>Kwh`, declared in its `state.linkFields` so rewind and
 * snapshots carry it. A port whose totals are missing is an error here, not a
 * ledger that quietly does not close.
 *
 * Emits generated/ac-ports.ts and the "Home AC bus" section of
 * docs/MODE_MATRIX.md (emitAcPortsMatrix).
 */

const PORT_KEYS = ['role', 'clockKey', 'hubKey', 'ledger', 'label', 'box'];
const ROLES = ['hub', 'source', 'load'];
const LEDGER_NAME = /^[A-Z][A-Za-z0-9]*$/;
/** Names the hub books itself: its battery, the grid and the house. */
const RESERVED = ['House', 'Battery', 'Grid', 'Start'];

const withPort = (devices) => devices.filter((d) => d.acPort !== undefined);

/** [source, sink] for every total the hub keeps, given the ports' ledger names. */
export function ledgerPairs(sources, loads) {
  return [
    ...sources.flatMap((s) => ['House', 'Battery', 'Grid', ...loads].map((k) => [s, k])),
    ...['Battery', 'Grid'].flatMap((s) => ['House', ...loads].map((k) => [s, k]))
  ];
}

/** Validation errors for every device's `acPort`. */
export function validateAcPorts(devices) {
  const errors = [];
  const ports = withPort(devices);
  if (!ports.length) return errors;
  const linkField = (d, key) => (d?.state?.linkFields ?? []).find((f) => f.key === key);
  const hubs = ports.filter((d) => d.acPort?.role === 'hub');
  if (hubs.length !== 1) errors.push(`acPort: exactly one device is the hub, found ${hubs.length}`);
  const hub = hubs[0];
  const ledgers = new Set();
  const hubKeys = new Set();
  for (const d of ports) {
    const where = `${d.id}.acPort`;
    const p = d.acPort;
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      errors.push(`${where}: an object`);
      continue;
    }
    for (const k of Object.keys(p)) if (!PORT_KEYS.includes(k)) errors.push(`${where}: unknown property "${k}"`);
    if (!ROLES.includes(p.role)) errors.push(`${where}.role: one of ${ROLES.join(', ')}`);
    if (typeof p.label !== 'string' || !p.label) errors.push(`${where}.label: a string`);
    if (p.box !== undefined && (typeof p.box !== 'string' || !p.box)) errors.push(`${where}.box: a string`);
    if (linkField(d, p.clockKey)?.type !== 'nullable') {
      errors.push(`${where}.clockKey: "${p.clockKey}" is not a nullable field of ${d.id} state.linkFields`);
    }
    if (typeof p.ledger !== 'string' || !LEDGER_NAME.test(p.ledger)) errors.push(`${where}.ledger: a capitalised name`);
    else if (RESERVED.includes(p.ledger)) errors.push(`${where}.ledger: "${p.ledger}" is one of the hub's own`);
    else if (ledgers.has(p.ledger)) errors.push(`${where}.ledger: duplicate "${p.ledger}"`);
    ledgers.add(p.ledger);
    if (p.role === 'hub') {
      if (p.hubKey !== undefined) errors.push(`${where}.hubKey: the hub has none`);
    } else {
      if (!linkField(hub, p.hubKey)) errors.push(`${where}.hubKey: "${p.hubKey}" is not in ${hub?.id ?? 'the hub'} state.linkFields`);
      else if (hubKeys.has(p.hubKey)) errors.push(`${where}.hubKey: duplicate "${p.hubKey}"`);
      hubKeys.add(p.hubKey);
    }
  }
  if (errors.length) return errors;
  const named = (...roles) => ports.filter((d) => roles.includes(d.acPort.role)).map((d) => d.acPort.ledger);
  for (const key of ['homeLedgerStartKwh', ...ledgerPairs(named('hub', 'source'), named('load')).map(([a, b]) => `homeLedger${a}${b}Kwh`)]) {
    if (!linkField(hub, key)) errors.push(`${hub.id}: state.linkFields needs "${key}" (a total of the AC bus ledger)`);
  }
  return errors;
}

export function emitAcPortsTs(devices, header) {
  const row = (d) => {
    const { role, clockKey, hubKey, ledger, label, box } = d.acPort;
    return JSON.stringify({ device: d.id, role, clockKey, hubKey: hubKey ?? null, ledger, label, box: box ?? label });
  };
  const ports = withPort(devices);
  const hub = ports.find((d) => d.acPort.role === 'hub');
  return `${header}
export interface AcPortDecl {
  /** Catalog device id. */
  device: string;
  /** The sign of the port's power: a source is + into the bus, a load − out of it. */
  role: 'hub' | 'source' | 'load';
  /** Its nullable clock scale; null while the bench is not linked. */
  clockKey: string;
  /** The hub field that holds this port's AC power, W, never negative (null: the hub itself). */
  hubKey: string | null;
  /** Its name in the hub's \`homeLedger<Source><Sink>Kwh\` keys. */
  ledger: string;
  label: string;
  /** Its box in the Sankey. */
  box: string;
}

/** The bench whose battery and grid connection balance the home AC bus. */
export const AC_HUB: AcPortDecl = ${hub ? row(hub) : 'null as never'};

/** Every other bench with an \`acPort\` in physics/devices.json. */
export const AC_MEMBERS: readonly AcPortDecl[] = [
${ports.filter((d) => d !== hub).map((d) => `  ${row(d)}`).join(',\n')}
];
`;
}

/** The MODE_MATRIX.md section: who is on the home AC bus, and which way the power goes. */
export function emitAcPortsMatrix(devices) {
  const sign = { hub: 'balances the bus (battery and grid)', source: '+ into the bus', load: '− out of the bus' };
  const rows = withPort(devices).map((d) => {
    const p = d.acPort;
    return `| \`${d.id}\` | ${p.role} | ${sign[p.role]} | ${p.hubKey ? `\`${p.hubKey}\`` : '—'} | \`${p.clockKey}\` | \`${p.ledger}\` |`;
  });
  return `## Home AC bus

An \`acPort\` block puts a bench on the bus that \`?homeMobility=1\` links
([ADR-0023](adr/0023-home-mobility-transfer.md)): one clock scale and one stepper
for every member, and a kWh total on the hub for every source → sink pair
(\`homeLedger<Source><Sink>Kwh\`). Only a plant that closes its own energy balance
may have one.

| Device \`id\` | Role | Power | Hub field (W) | Clock scale | Ledger name |
|---|---|---|---|---|---|
${rows.join('\n')}
`;
}
