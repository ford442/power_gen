/**
 * MobilityNetwork (ADR-0023) — the house charges the scooter, and the scooter
 * rides a daily commute on what it was given.
 *
 * The other lab buses draw or seed; this one moves energy. The charger's AC
 * draw is part of the home bench's load, and the same watts (less the charger's
 * loss) enter the scooter's pack over the same simulated seconds.
 *
 * What makes that conserve energy:
 *
 *   - **One clock.** Both plants integrate `scale × dt` with the same `scale`
 *     over the same substeps. It is {@link MOBILITY_CLOCK}`.parked` (the home
 *     bench's own two-minute day) while the scooter stands, and `.riding`
 *     while it rides; it only changes between batches.
 *   - **One stepper.** The session steps the pair (`_busOwned`), so a renderer
 *     that culls one bench, or focuses the other, cannot let them drift apart.
 *     With an unrelated bench in focus the pair pauses together.
 *   - **Pre-step writes only.** The charger power is fixed for a batch and
 *     written to both plants before either steps, as the other buses do.
 *
 * Every other bench stays outside: nothing here reads the illustrative
 * `energyPipes`, and this bus neither implies nor is implied by another flag.
 * Simulated, not metrology.
 */
import {
  BATTERY_ETA,
  HOME_LEDGER_KEYS,
  HOME_SOLAR,
  HOME_SOLAR_TIME_SCALE,
  clarityFromDrive,
  planeOfArrayIrradiance
} from '../devices/quanta/home-solar';
import { COMMUTE, TRIP, isRiding, legProgressM } from '../devices/quanta/commute-route';
import { SCOOTER, SCOOTER_LEDGER_KEYS, scooterOcvV, scooterStoredKwh } from '../devices/quanta/e-scooter-plant';
import { stepDevicePhysicsBatch, type DevicePhysicsState } from '../renderers/shared/device-physics';
import type { LabMobilityStepper, PlantBatch, SessionDeviceMap } from '../session/lab-session';
import { devicePhysics } from '../session/apply-wasm-plant';
import { homeLinkState, scooterLinkState } from '../renderers/shared/home-mobility-state';
import { challengeVerdict, startChallenge } from './challenge';
import { decodeMobility, encodeMobility } from './share';

export const HOME_ID = 'home-solar';
export const SCOOTER_ID = 'e-scooter';

/** Simulated seconds per lab second, for both plants. */
export const MOBILITY_CLOCK = Object.freeze({ parked: HOME_SOLAR_TIME_SCALE, riding: 120 });

/** A small 54.6 V charger: constant current, then constant voltage until the current tapers off. */
export const CHARGER = Object.freeze({
  currentA: 4,
  voltageV: 54.6,
  cutoffA: 0.2,
  /** Wall → pack. */
  efficiency: 0.9
});

const DT_CLAMP_S = 0.1;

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

/** Energy in the home battery, kWh. */
export function homeStoredKwh(s: Partial<DevicePhysicsState>): number {
  return ((s.homeSolarSoc ?? 0) * HOME_SOLAR.batteryCapacityWh) / 1000;
}

/** What the home battery's one-way efficiencies cost since the ledger started, kWh. */
export function homeBatteryLossKwh(s: Partial<DevicePhysicsState>): number {
  const given = (s.homeLedgerBatteryHouseKwh ?? 0) + (s.homeLedgerBatteryScooterKwh ?? 0);
  return (s.homeLedgerPvBatteryKwh ?? 0) * (1 - BATTERY_ETA) + given * (1 / BATTERY_ETA - 1);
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

export interface MobilityPair {
  home: DevicePhysicsState;
  scooter: DevicePhysicsState;
}

/** The slice of `LabSession` the bus needs. */
export interface MobilityHost {
  readonly currentView: string;
  readonly devices: SessionDeviceMap;
  readonly devicesEnabled: Record<string, boolean>;
}

export class MobilityNetwork implements LabMobilityStepper {
  private enabled = false;

  constructor(private readonly host: MobilityHost) {}

  get couplingEnabled(): boolean {
    return this.enabled;
  }

  setCouplingEnabled(enabled: boolean): void {
    this.enabled = !!enabled;
    this.link();
  }

  owns(deviceId: string): boolean {
    return (deviceId === HOME_ID || deviceId === SCOOTER_ID) && this.plants() !== null;
  }

  /** Both plants while they are linked, else null. Never changes them, so a rewound frame stays as it was. */
  pair(): MobilityPair | null {
    const pair = this.plants();
    return pair && isLinked(pair) ? pair : null;
  }

  private plants(): MobilityPair | null {
    const { devices, devicesEnabled } = this.host;
    if (!this.enabled || devicesEnabled[HOME_ID] === false || devicesEnabled[SCOOTER_ID] === false) return null;
    const home = devicePhysics(devices[HOME_ID]);
    const scooter = devicePhysics(devices[SCOOTER_ID]);
    return home && scooter ? { home, scooter } : null;
  }

  /** The linked pair; null (both benches handed back) while the bus is off or a bench is switched off. */
  private link(): MobilityPair | null {
    const pair = this.plants();
    if (!pair) {
      this.release();
      return null;
    }
    // A plant without the scale is new, reset, or restored from an unlinked snapshot.
    if (!isLinked(pair)) engage(pair);
    pair.home._busOwned = true;
    pair.scooter._busOwned = true;
    return pair;
  }

  /** Whether the pair runs in this view: the overview, or either bench in focus. */
  running(): boolean {
    const view = this.host.currentView || 'overview';
    return view === 'overview' || view === HOME_ID || view === SCOOTER_ID;
  }

  step(batch: PlantBatch): void {
    const labS = batch.simSteps.reduce((sum, dt) => sum + Math.max(0, Math.min(DT_CLAMP_S, dt)), 0);
    if (!(labS > 0) || batch.replayLocked) return;
    const pair = this.link();
    if (!pair || !this.running()) return;
    prepareBatch(pair, labS, batch.drive);
    stepDevicePhysicsBatch(pair.home, batch.simSteps, batch.drive, { fromBus: true });
    stepDevicePhysicsBatch(pair.scooter, batch.simSteps, batch.drive, { fromBus: true });
    const verdict = challengeVerdict(pair);
    if (verdict !== null) {
      pair.scooter.scooterChallenge = verdict;
      pair.home.homeSolarSkySetpoint = null;
    }
  }

  // ── what the learner does ──────────────────────────────────────────────────

  /** Come home if needed, plug in, and charge now (whatever "Charge from" says). */
  parkAndCharge(): void {
    const sc = this.link()?.scooter;
    if (!sc) return;
    sc.scooterPlugged = true;
    sc.scooterChargeNow = true;
    if (sc.scooterTripMode !== TRIP.HOME) sc.scooterTripMode = TRIP.BACK;
  }

  unplug(): void {
    const sc = this.link()?.scooter;
    if (!sc) return;
    sc.scooterPlugged = false;
    sc.scooterChargeNow = false;
  }

  /** Start the next leg: to work from home, home from work. */
  ride(): void {
    const pair = this.link();
    if (!pair) return;
    const { home, scooter } = pair;
    if (scooter.scooterTripMode === TRIP.HOME) depart(scooter, home.homeSolarDay ?? 0);
    else if (scooter.scooterTripMode === TRIP.AWAY) scooter.scooterTripMode = TRIP.BACK;
  }

  setSchedule(on: boolean): void {
    const sc = this.link()?.scooter;
    if (sc) sc.scooterSchedule = !!on;
  }

  resetLedger(): void {
    const pair = this.link();
    if (!pair) return;
    clearLedger(pair);
    if (pair.scooter.scooterChallenge) endChallenge(pair);
  }

  startChallenge(): void {
    const pair = this.link();
    if (!pair) return;
    startChallenge(pair);
    clearLedger(pair);
  }

  stopChallenge(): void {
    const pair = this.link();
    if (pair) endChallenge(pair);
  }

  share(): string | null {
    const pair = this.pair();
    return pair && encodeMobility(pair);
  }

  /** Continue a shared day. False (and nothing changed) when the text is not one. */
  applyShare(text: string): boolean {
    const day = decodeMobility(text);
    const pair = day && this.link();
    if (!day || !pair) return false;
    Object.assign(pair.home, day.home);
    Object.assign(pair.scooter, day.scooter);
    return true;
  }

  /** Hand both benches back to their own clocks. */
  private release(): void {
    const home = devicePhysics(this.host.devices[HOME_ID]);
    const sc = devicePhysics(this.host.devices[SCOOTER_ID]);
    if (home?._busOwned || home?.homeSolarClockScale != null) {
      home._busOwned = false;
      home.homeSolarClockScale = null;
      home.homeSolarScooterW = 0;
      home.homeSolarSkySetpoint = null;
    }
    if (sc?._busOwned || sc?.scooterClockScale != null) {
      sc._busOwned = false;
      sc.scooterClockScale = null;
      sc.scooterSunCoupledWm2 = null;
      sc.scooterChargerW = 0;
      sc.scooterChallenge = 0;
    }
  }
}

function endChallenge({ home, scooter }: MobilityPair): void {
  scooter.scooterChallenge = 0;
  home.homeSolarSkySetpoint = null;
}

function depart(sc: DevicePhysicsState, day: number): void {
  sc.scooterTripMode = TRIP.OUT;
  sc.scooterRouteM = 0;
  sc.scooterDwellS = 0;
  sc.scooterLastOutDay = day;
  sc.scooterChargeNow = false;
}

function clearLedger({ home, scooter }: MobilityPair): void {
  for (const key of HOME_LEDGER_KEYS) home[key] = 0;
  for (const key of SCOOTER_LEDGER_KEYS) scooter[key] = 0;
  scooter.scooterLedgerKm = 0;
  home.homeLedgerStartKwh = homeStoredKwh(home);
  scooter.scooterLedgerStartKwh = scooterStoredKwh(scooter);
}

function isLinked({ home, scooter }: MobilityPair): boolean {
  return home.homeSolarClockScale != null && scooter.scooterClockScale != null;
}

/** Link two isolated plants: parked at home, on the charger, books at zero. */
function engage({ home, scooter }: MobilityPair): void {
  Object.assign(home, homeLinkState(), { homeSolarClockScale: MOBILITY_CLOCK.parked });
  Object.assign(scooter, scooterLinkState(), {
    scooterClockScale: MOBILITY_CLOCK.parked,
    scooterSunCoupledWm2: 0,
    scooterSpeedMps: 0
  });
  clearLedger({ home, scooter });
}

/** Everything one batch holds constant: the leg, the clock, the sun, the charger. */
function prepareBatch({ home, scooter }: MobilityPair, labS: number, drive: number): void {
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
      if (day > (scooter.scooterLastOutDay ?? -1) && hour >= plan.departHour && hour < plan.departHour + 1) depart(scooter, day);
    } else if (scooter.scooterTripMode === TRIP.AWAY
      && hoursSince(hour, plan.returnHour) < hoursSince(plan.departHour, plan.returnHour)) {
      scooter.scooterTripMode = TRIP.BACK;
    }
  }

  const scale = isRiding(scooter.scooterTripMode) ? MOBILITY_CLOCK.riding : MOBILITY_CLOCK.parked;
  home.homeSolarClockScale = scale;
  scooter.scooterClockScale = scale;

  const clarity = home.homeSolarSkySetpoint ?? clarityFromDrive(drive);
  scooter.scooterSunCoupledWm2 = planeOfArrayIrradiance(hour, clarity, 0);

  const dcW = chargeAllowed(scooter, hour) ? chargerPowerW(scooter.scooterSoc ?? 0, labS * scale) : 0;
  scooter.scooterChargerW = dcW;
  home.homeSolarScooterW = dcW / CHARGER.efficiency;
}
