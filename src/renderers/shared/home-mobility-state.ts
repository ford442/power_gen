/**
 * Plant state of the home ↔ scooter link (ADR-0023), on top of the two benches'
 * own fields. It lives on the plants, not on the bus, so snapshots, rewind and
 * the CSV carry it like any other plant state. A bench whose `…ClockScale` is
 * null or absent is isolated and reads none of it.
 *
 * Every `…Kwh` is a running total since the ledger started. Simulated, not metrology.
 */
export interface HomeMobilityPhysicsExtension {
  // ── home-solar ──
  /** Simulated seconds per lab second while linked; null = the bench's own day. */
  homeSolarClockScale?: number | null;
  /** Midnights passed since the link was made. */
  homeSolarDay?: number;
  /** AC power the scooter's charger draws from the house bus, W. */
  homeSolarScooterW?: number;
  /** Sky clarity fixed by the commute challenge, 0..1; null = the drive slider. */
  homeSolarSkySetpoint?: number | null;
  homeLedgerPvHouseKwh?: number;
  homeLedgerPvBatteryKwh?: number;
  homeLedgerPvGridKwh?: number;
  homeLedgerPvScooterKwh?: number;
  homeLedgerBatteryHouseKwh?: number;
  homeLedgerBatteryScooterKwh?: number;
  homeLedgerGridHouseKwh?: number;
  homeLedgerGridScooterKwh?: number;
  /** Energy stored in the home battery when the ledger started. */
  homeLedgerStartKwh?: number;

  // ── e-scooter ──
  /** Simulated seconds per lab second while linked; null = real time. */
  scooterClockScale?: number | null;
  /** Where the commuter is: `TRIP` in devices/quanta/commute-route.ts. */
  scooterTripMode?: number;
  /** Distance from home along the route, m. */
  scooterRouteM?: number;
  /** Left to wait at a stop, s. */
  scooterDwellS?: number;
  /** The charger is connected whenever the scooter is at home. */
  scooterPlugged?: boolean;
  /** "Park & charge" overrides a later "Charge from" hour until the next ride. */
  scooterChargeNow?: boolean;
  /** Ride to work and back every day. */
  scooterSchedule?: boolean;
  /** Day index of the last scheduled ride out (−1: none). */
  scooterLastOutDay?: number;
  scooterCommuteKmh?: number | null;
  scooterDepartHour?: number | null;
  scooterReturnHour?: number | null;
  scooterChargeFromHour?: number | null;
  /** Charger output into the pack, W (DC). */
  scooterChargerW?: number;
  /** Horizontal irradiance from the home bench's sky, W/m²; null = the bench's own. */
  scooterSunCoupledWm2?: number | null;
  scooterLedgerChargerKwh?: number;
  scooterLedgerDeckKwh?: number;
  scooterLedgerGeneratorKwh?: number;
  scooterLedgerRegenKwh?: number;
  scooterLedgerRoadKwh?: number;
  scooterLedgerHeatKwh?: number;
  /** Ridden (not pushed) since the ledger started, km. */
  scooterLedgerKm?: number;
  /** Pack, kinetic and height energy when the ledger started. */
  scooterLedgerStartKwh?: number;
  /** Commute challenge: 0 none, 1 running, 2 won, 3 lost. */
  scooterChallenge?: number;
}

/**
 * The link's keys on an isolated home bench. Both plants are created with
 * theirs, so rewinding to before the link was made puts every one of them back.
 */
export function homeLinkState(): HomeMobilityPhysicsExtension {
  return {
    homeSolarClockScale: null,
    homeSolarDay: 0,
    homeSolarScooterW: 0,
    homeSolarSkySetpoint: null,
    homeLedgerPvHouseKwh: 0,
    homeLedgerPvBatteryKwh: 0,
    homeLedgerPvGridKwh: 0,
    homeLedgerPvScooterKwh: 0,
    homeLedgerBatteryHouseKwh: 0,
    homeLedgerBatteryScooterKwh: 0,
    homeLedgerGridHouseKwh: 0,
    homeLedgerGridScooterKwh: 0,
    homeLedgerStartKwh: 0
  };
}

/** The same for the scooter: at home and on the charger. The four commute sliders are not part of it. */
export function scooterLinkState(): HomeMobilityPhysicsExtension {
  return {
    scooterClockScale: null,
    scooterTripMode: 0,
    scooterRouteM: 0,
    scooterDwellS: 0,
    scooterPlugged: true,
    scooterChargeNow: false,
    scooterSchedule: true,
    scooterLastOutDay: -1,
    scooterChargerW: 0,
    scooterSunCoupledWm2: null,
    scooterLedgerChargerKwh: 0,
    scooterLedgerDeckKwh: 0,
    scooterLedgerGeneratorKwh: 0,
    scooterLedgerRegenKwh: 0,
    scooterLedgerRoadKwh: 0,
    scooterLedgerHeatKwh: 0,
    scooterLedgerKm: 0,
    scooterLedgerStartKwh: 0,
    scooterChallenge: 0
  };
}
