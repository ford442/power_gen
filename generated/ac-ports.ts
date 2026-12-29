/**
 * AUTO-GENERATED from physics/devices.json — do not edit.
 * Regenerate: npm run codegen:catalog
 */

export interface AcPortDecl {
  /** Catalog device id. */
  device: string;
  /** The sign of the port's power: a source is + into the bus, a load − out of it. */
  role: 'hub' | 'source' | 'load';
  /** Its nullable clock scale; null while the bench is not linked. */
  clockKey: string;
  /** The hub field that holds this port's AC power, W, never negative (null: the hub itself). */
  hubKey: string | null;
  /** Its name in the hub's `homeLedger<Source><Sink>Kwh` keys. */
  ledger: string;
  label: string;
  /** Its box in the Sankey. */
  box: string;
}

/** The bench whose battery and grid connection balance the home AC bus. */
export const AC_HUB: AcPortDecl = {"device":"home-solar","role":"hub","clockKey":"homeSolarClockScale","hubKey":null,"ledger":"Pv","label":"Solar","box":"Solar"};

/** Every other bench with an `acPort` in physics/devices.json. */
export const AC_MEMBERS: readonly AcPortDecl[] = [
  {"device":"e-scooter","role":"load","clockKey":"scooterClockScale","hubKey":"homeSolarScooterW","ledger":"Scooter","label":"Scooter","box":"Scooter charger"}
];
