/**
 * MobilityNetwork (ADR-0023) — the home AC bus as the app uses it: who is on it,
 * and what a learner can tell the scooter to do.
 *
 * How energy moves and why it is conserved is ./energy-bus.ts; what a bench does
 * on the bus is its member file. To add one: an `acPort` in physics/devices.json
 * and a member in {@link MEMBERS} (ADR-0023 → "Add a member").
 *
 * Every other bench stays outside: nothing here reads the illustrative
 * `energyPipes`, and this bus neither implies nor is implied by another flag.
 * Simulated, not metrology.
 */
import { TRIP } from '../devices/quanta/commute-route';
import type { DevicePhysicsState } from '../renderers/shared/device-physics';
import type { LabMobilityStepper } from '../session/lab-session';
import { startChallenge } from './challenge';
import { EnergyBus, type BusMember, type MobilityHost } from './energy-bus';
import { SCOOTER_ID, departScooter, scooterMember } from './scooter-member';
import { decodeMobility, encodeMobility } from './share';

export { homeBatteryLossKwh, homeStoredKwh } from './home-hub';
export * from './scooter-member';

/** One per `acPort` in the catalog that is not the hub (`test:home-mobility` checks). */
export const MEMBERS: readonly BusMember[] = [scooterMember];

/** The two benches the commute, its panel and its challenge are about. */
export interface MobilityPair {
  home: DevicePhysicsState;
  scooter: DevicePhysicsState;
}

export class MobilityNetwork extends EnergyBus implements LabMobilityStepper {
  constructor(host: MobilityHost, members: readonly BusMember[] = MEMBERS) {
    super(host, members);
  }

  /** House and scooter while both are linked, else null. Never changes them, so a rewound frame stays as it was. */
  pair(): MobilityPair | null {
    const home = this.hub();
    const scooter = this.member(SCOOTER_ID);
    return home && scooter ? { home, scooter } : null;
  }

  /** The same, after linking whatever is not yet linked. */
  private linkedPair(): MobilityPair | null {
    this.link();
    return this.pair();
  }

  // ── what the learner does ──────────────────────────────────────────────────

  /** Come home if needed, plug in, and charge now (whatever "Charge from" says). */
  parkAndCharge(): void {
    const sc = this.linkedPair()?.scooter;
    if (!sc) return;
    sc.scooterPlugged = true;
    sc.scooterChargeNow = true;
    if (sc.scooterTripMode !== TRIP.HOME) sc.scooterTripMode = TRIP.BACK;
  }

  unplug(): void {
    const sc = this.linkedPair()?.scooter;
    if (!sc) return;
    sc.scooterPlugged = false;
    sc.scooterChargeNow = false;
  }

  /** Start the next leg: to work from home, home from work. */
  ride(): void {
    const pair = this.linkedPair();
    if (!pair) return;
    const { home, scooter } = pair;
    if (scooter.scooterTripMode === TRIP.HOME) departScooter(scooter, home.homeSolarDay ?? 0);
    else if (scooter.scooterTripMode === TRIP.AWAY) scooter.scooterTripMode = TRIP.BACK;
  }

  setSchedule(on: boolean): void {
    const sc = this.linkedPair()?.scooter;
    if (sc) sc.scooterSchedule = !!on;
  }

  resetLedger(): void {
    this.clearLedgers();
    const pair = this.pair();
    if (pair?.scooter.scooterChallenge) endChallenge(pair);
  }

  startChallenge(): void {
    const pair = this.linkedPair();
    if (!pair) return;
    startChallenge(pair);
    this.clearLedgers();
  }

  stopChallenge(): void {
    const pair = this.linkedPair();
    if (pair) endChallenge(pair);
  }

  share(): string | null {
    const pair = this.pair();
    return pair && encodeMobility(pair);
  }

  /** Continue a shared day. False (and nothing changed) when the text is not one. */
  applyShare(text: string): boolean {
    const day = decodeMobility(text);
    const pair = day && this.linkedPair();
    if (!day || !pair) return false;
    Object.assign(pair.home, day.home);
    Object.assign(pair.scooter, day.scooter);
    return true;
  }
}

function endChallenge({ home, scooter }: MobilityPair): void {
  scooter.scooterChallenge = 0;
  home.homeSolarSkySetpoint = null;
}
