/**
 * The e-scooter on the home AC bus (ADR-0023): a load. Its charger is constant
 * current, then constant voltage; the wall takes the pack's watts over the
 * charger's efficiency. While it stands at home it may charge; it rides a daily
 * commute on what it was given, and slows the bus's clock while it does.
 */
import { COMMUTE, TRIP, isRiding, legProgressM } from '../devices/quanta/commute-route';
import { SCOOTER, SCOOTER_LEDGER_KEYS, scooterOcvV, scooterStoredKwh } from '../devices/quanta/e-scooter-plant';
import { HOME_SOLAR_TIME_SCALE, planeOfArrayIrradiance } from '../devices/quanta/home-solar';
import type { DevicePhysicsState } from '../renderers/shared/device-physics';
import { scooterLinkState } from '../renderers/shared/home-mobility-state';
import { challengeVerdict } from './challenge';
import type { BusMember } from './energy-bus';

export const SCOOTER_ID = 'e-scooter';

/** Simulated seconds per lab second, for every plant on the bus. */
export const MOBILITY_CLOCK = Object.freeze({ parked: HOME_SOLAR_TIME_SCALE, riding: 120 });

/** A small 54.6 V charger: constant current, then constant voltage until the current tapers off. */
export const CHARGER = Object.freeze({
  currentA: 4,
  voltageV: 54.6,
  cutoffA: 0.2,
  /** Wall → pack. */
  efficiency: 0.9
});

/**
 * Charger output, W (DC at the pack), held for `holdS` simulated seconds:
 * constant current, then the current that keeps the terminals at 54.6 V, never
 * more charge than the pack has room for in that time, 0 once it has tapered off.
 */
export function chargerPowerW(soc: number, holdS = 0): number {
  const ocv = scooterOcvV(soc);
  const cv = (CHARGER.voltageV - ocv) / SCOOTER.packResistanceOhm;
  const room = holdS > 0 ? ((1 - soc) * SCOOTER.capacityAh * 3600) / holdS / SCOOTER.chargeEfficiency : Infinity;
  const taper = Math.min(CHARGER.currentA, cv);
  if (taper < CHARGER.cutoffA) return 0;
  const i = Math.max(0, Math.min(taper, room));
  return i * (ocv + i * SCOOTER.packResistanceOhm);
}

/** Hours from `from` forward to `to` on a 24 h clock. */
export function hoursSince(to: number, from: number): number {
  return (((to - from) % 24) + 24) % 24;
}

export interface MobilityPlan {
  departHour: number;
  returnHour: number;
  /** null: as soon as it is home. */
  chargeFromHour: number | null;
}

const num = (v: number | null | undefined, fallback: number): number =>
  (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export function mobilityPlan(sc: DevicePhysicsState): MobilityPlan {
  const from = sc.scooterChargeFromHour;
  return {
    departHour: num(sc.scooterDepartHour, COMMUTE.departHour),
    returnHour: num(sc.scooterReturnHour, COMMUTE.returnHour),
    chargeFromHour: typeof from === 'number' && Number.isFinite(from) ? from : null
  };
}

/** Whether a scooter at home may charge at `hour` under this plan. */
export function chargeAllowed(sc: DevicePhysicsState, hour: number): boolean {
  if (sc.scooterTripMode !== TRIP.HOME || !sc.scooterPlugged) return false;
  const { chargeFromHour, departHour } = mobilityPlan(sc);
  return !!sc.scooterChargeNow || chargeFromHour === null
    || hoursSince(hour, chargeFromHour) < hoursSince(departHour, chargeFromHour);
}

/** Start a ride to work on `day`. */
export function departScooter(sc: DevicePhysicsState, day: number): void {
  sc.scooterTripMode = TRIP.OUT;
  sc.scooterRouteM = 0;
  sc.scooterDwellS = 0;
  sc.scooterLastOutDay = day;
  sc.scooterChargeNow = false;
}

/** Arrivals first, then the schedule. */
function planTrip(scooter: DevicePhysicsState, home: DevicePhysicsState): void {
  const hour = home.homeSolarHour ?? 0;
  const day = home.homeSolarDay ?? 0;
  const plan = mobilityPlan(scooter);

  if (isRiding(scooter.scooterTripMode)
    && legProgressM(scooter.scooterTripMode!, scooter.scooterRouteM ?? 0) >= COMMUTE.legM
    && !scooter.scooterSpeedMps) {
    const arrivedHome = scooter.scooterTripMode === TRIP.BACK;
    scooter.scooterTripMode = arrivedHome ? TRIP.HOME : TRIP.AWAY;
    scooter.scooterRouteM = arrivedHome ? 0 : COMMUTE.legM;
    scooter.scooterDwellS = 0;
  }
  if (scooter.scooterSchedule) {
    if (scooter.scooterTripMode === TRIP.HOME) {
      if (day > (scooter.scooterLastOutDay ?? -1) && hour >= plan.departHour && hour < plan.departHour + 1) departScooter(scooter, day);
    } else if (scooter.scooterTripMode === TRIP.AWAY
      && hoursSince(hour, plan.returnHour) < hoursSince(plan.departHour, plan.returnHour)) {
      scooter.scooterTripMode = TRIP.BACK;
    }
  }
}

export const scooterMember: BusMember = {
  id: SCOOTER_ID,

  /** Parked at home, on the charger. */
  join(scooter, home) {
    Object.assign(scooter, scooterLinkState(), { scooterSunCoupledWm2: 0, scooterSpeedMps: 0 });
    home.homeSolarSkySetpoint = null;
  },

  leave(scooter, home) {
    scooter.scooterSunCoupledWm2 = null;
    scooter.scooterChargerW = 0;
    scooter.scooterChallenge = 0;
    if (home) home.homeSolarSkySetpoint = null;
  },

  clearLedger(scooter) {
    for (const key of SCOOTER_LEDGER_KEYS) scooter[key] = 0;
    scooter.scooterLedgerKm = 0;
    scooter.scooterLedgerStartKwh = scooterStoredKwh(scooter);
  },

  plan: planTrip,

  clockScale: (scooter) => (isRiding(scooter.scooterTripMode) ? MOBILITY_CLOCK.riding : MOBILITY_CLOCK.parked),

  /** The pack takes `scooterChargerW` while it steps; the wall gives that over the efficiency. */
  powerW(scooter, { hour, clarity, holdS }) {
    scooter.scooterSunCoupledWm2 = planeOfArrayIrradiance(hour, clarity, 0);
    const dcW = chargeAllowed(scooter, hour) ? chargerPowerW(scooter.scooterSoc ?? 0, holdS) : 0;
    scooter.scooterChargerW = dcW;
    return -dcW / CHARGER.efficiency;
  },

  settle(scooter, home) {
    const verdict = challengeVerdict({ home, scooter });
    if (verdict === null) return;
    scooter.scooterChallenge = verdict;
    home.homeSolarSkySetpoint = null;
  }
};
