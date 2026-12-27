/**
 * "Commute 20 km using no grid energy" (ADR-0023) — one simulated day.
 *
 * It starts at 06:00 under a fixed overcast sky with the home battery low. The
 * plan as it stands (out at 8, home at 17, plug in on arrival) finds that
 * battery empty in the evening and charges from the grid. Won when the scooter
 * is home again with 20 km ridden and as much charge as it left with, and no
 * more than a rounding error of grid energy (or any petrol) went into it. The
 * learner's levers are the bench's own: when to ride, when to charge, how fast,
 * and how much the house uses.
 */
import { TRIP } from '../devices/quanta/commute-route';
import { HOME_SOLAR } from '../devices/quanta/home-solar';
import type { DevicePhysicsState } from '../renderers/shared/device-physics';

export const CHALLENGE = Object.freeze({
  km: 20,
  startHour: 6,
  hours: 24,
  /** Fixed sky clarity: overcast, the drive slider at zero. */
  sky: HOME_SOLAR.clarityMin,
  homeSoc: 0.2,
  scooterSoc: 0.9,
  /** Grid energy that still counts as none, kWh. */
  gridKwh: 0.005
});

export const CHALLENGE_STATE = Object.freeze({ NONE: 0, RUNNING: 1, WON: 2, LOST: 3 });

interface Pair {
  home: DevicePhysicsState;
  scooter: DevicePhysicsState;
}

/** Set both benches to the starting conditions (the caller restarts the ledger). */
export function startChallenge({ home, scooter }: Pair): void {
  home.homeSolarHour = CHALLENGE.startHour;
  home.homeSolarDay = 0;
  home.homeSolarSoc = CHALLENGE.homeSoc;
  home.homeSolarYieldKwh = 0;
  home.homeSolarSkySetpoint = CHALLENGE.sky;
  scooter.scooterSoc = CHALLENGE.scooterSoc;
  scooter.scooterTripMode = TRIP.HOME;
  scooter.scooterSpeedMps = 0;
  scooter.scooterRouteM = 0;
  scooter.scooterDwellS = 0;
  scooter.scooterPlugged = true;
  scooter.scooterChargeNow = false;
  scooter.scooterSchedule = true;
  scooter.scooterLastOutDay = -1;
  scooter.scooterFuelG = 0;
  scooter.scooterIceOn = false;
  scooter.scooterChallenge = CHALLENGE_STATE.RUNNING;
}

export interface ChallengeProgress {
  km: number;
  gridKwh: number;
  fuelG: number;
  soc: number;
  /** Simulated hours since the start. */
  hours: number;
  atHome: boolean;
}

export function challengeProgress({ home, scooter }: Pair): ChallengeProgress {
  return {
    km: scooter.scooterLedgerKm ?? 0,
    gridKwh: home.homeLedgerGridScooterKwh ?? 0,
    fuelG: scooter.scooterFuelG ?? 0,
    soc: scooter.scooterSoc ?? 0,
    hours: (home.homeSolarDay ?? 0) * 24 + (home.homeSolarHour ?? 0) - CHALLENGE.startHour,
    atHome: scooter.scooterTripMode === TRIP.HOME
  };
}

/** The new state of a running challenge, or null while it is undecided (or not running). */
export function challengeVerdict(pair: Pair): number | null {
  if (pair.scooter.scooterChallenge !== CHALLENGE_STATE.RUNNING) return null;
  const p = challengeProgress(pair);
  if (p.gridKwh > CHALLENGE.gridKwh || p.fuelG > 0) return CHALLENGE_STATE.LOST;
  // Two legs are 20 km to the metre; the rider rolls a little past each line.
  if (p.km >= CHALLENGE.km - 0.05 && p.atHome && p.soc >= CHALLENGE.scooterSoc) return CHALLENGE_STATE.WON;
  return p.hours >= CHALLENGE.hours ? CHALLENGE_STATE.LOST : null;
}
