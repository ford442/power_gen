/**
 * EnergyBus (ADR-0023) — the home AC bus: one hub, any number of members.
 *
 * The other lab buses draw or seed; this one moves energy. A member's AC power
 * is part of the hub's own balance, and the same watts are what the member's
 * plant gives or takes over the same simulated seconds.
 *
 * What makes that conserve energy:
 *
 *   - **One clock.** Every plant integrates `scale × dt` with the same `scale`
 *     over the same substeps. The slowest scale a member asks for wins, and it
 *     only changes between batches.
 *   - **One stepper.** The session steps the bus (`_busOwned`), so a renderer
 *     that culls one bench, or focuses another, cannot let them drift apart.
 *     With an unrelated bench in focus they pause together.
 *   - **Pre-step writes only.** Each port's power is fixed for a batch and known
 *     to both sides before any plant steps, as the other buses do.
 *
 * Who may join is the catalog's `acPort` rows; what a member does there is its
 * {@link BusMember}. This file knows no member by name. Simulated, not metrology.
 */
import { AC_HUB, AC_MEMBERS, field, setField, type AcPortDecl } from '../devices/ac-ports';
import { clarityFromDrive } from '../devices/quanta/home-solar';
import { stepDevicePhysicsBatch, type DevicePhysicsState } from '../renderers/shared/device-physics';
import { devicePhysics } from '../session/apply-wasm-plant';
import type { PlantBatch, SessionDeviceMap } from '../session/lab-session';
import { clearHubLedger, joinHub, leaveHub } from './home-hub';

const DT_CLAMP_S = 0.1;

/** What one batch holds constant for every member. */
export interface BusFrame {
  /** Hour of the simulated day, 0…24. */
  hour: number;
  /** Sky clarity over the house, 0…1. */
  clarity: number;
  /** Simulated seconds in the batch. */
  holdS: number;
}

/** What a bench does on the bus. All of its state is on the plants, so rewind and snapshots carry it. */
export interface BusMember {
  /** Catalog device id; the device has an `acPort`. */
  readonly id: string;
  /** Link an isolated plant: its link state at the start. The bus sets the clock. */
  join(state: DevicePhysicsState, hub: DevicePhysicsState): void;
  /** Hand the plant back to its own clock, and take back what it set on the hub. */
  leave(state: DevicePhysicsState, hub: DevicePhysicsState | null): void;
  /** Restart its books from what it holds now. */
  clearLedger(state: DevicePhysicsState): void;
  /** Decide what happens this batch (a trip starts, a mode changes), before the clock is set. */
  plan?(state: DevicePhysicsState, hub: DevicePhysicsState): void;
  /** Simulated seconds per lab second it can follow now; the slowest member sets the bus. */
  clockScale(state: DevicePhysicsState): number;
  /**
   * Its AC power for the whole batch, W: + into the bus, − out of it. The plant
   * must give or take exactly this while it steps.
   */
  powerW(state: DevicePhysicsState, frame: BusFrame): number;
  /** After every plant has stepped. */
  settle?(state: DevicePhysicsState, hub: DevicePhysicsState): void;
}

/** The slice of `LabSession` the bus needs. */
export interface MobilityHost {
  readonly currentView: string;
  readonly devices: SessionDeviceMap;
  readonly devicesEnabled: Record<string, boolean>;
}

interface Seat {
  member: BusMember;
  port: AcPortDecl;
}

/** The hub and the members that are on the bus with it. */
interface Linked {
  hub: DevicePhysicsState;
  members: (Seat & { state: DevicePhysicsState })[];
}

const isLinked = (state: DevicePhysicsState, port: AcPortDecl): boolean =>
  (state as unknown as Record<string, unknown>)[port.clockKey] != null;

export class EnergyBus {
  private enabled = false;
  private readonly seats: readonly Seat[];

  constructor(protected readonly host: MobilityHost, members: readonly BusMember[]) {
    this.seats = members.map((member) => {
      const port = AC_MEMBERS.find((p) => p.device === member.id);
      if (!port) throw new Error(`${member.id} has no acPort in physics/devices.json`);
      return { member, port };
    });
  }

  get couplingEnabled(): boolean {
    return this.enabled;
  }

  setCouplingEnabled(enabled: boolean): void {
    this.enabled = !!enabled;
    this.link();
  }

  owns(deviceId: string): boolean {
    const bus = this.present();
    return bus !== null && (deviceId === AC_HUB.device || bus.members.some((m) => m.member.id === deviceId));
  }

  /** The hub while the bus is linked, else null. Never changes a plant, so a rewound frame stays as it was. */
  hub(): DevicePhysicsState | null {
    const hub = this.present()?.hub;
    return hub && isLinked(hub, AC_HUB) ? hub : null;
  }

  /** A member's plant while it is linked, else null. Changes nothing either. */
  member(deviceId: string): DevicePhysicsState | null {
    const m = this.hub() && this.present()?.members.find((x) => x.member.id === deviceId);
    return m && isLinked(m.state, m.port) ? m.state : null;
  }

  /** Whether the bus runs in this view: the overview, or any bench on it in focus. */
  running(): boolean {
    const view = this.host.currentView || 'overview';
    return view === 'overview' || this.owns(view);
  }

  step(batch: PlantBatch): void {
    const labS = batch.simSteps.reduce((sum, dt) => sum + Math.max(0, Math.min(DT_CLAMP_S, dt)), 0);
    if (!(labS > 0) || batch.replayLocked) return;
    const bus = this.link();
    if (!bus || !this.running()) return;
    prepareBatch(bus, labS, batch.drive);
    for (const state of [bus.hub, ...bus.members.map((m) => m.state)]) {
      stepDevicePhysicsBatch(state, batch.simSteps, batch.drive, { fromBus: true });
    }
    for (const { member, state } of bus.members) member.settle?.(state, bus.hub);
  }

  /** Start every book again from what each plant holds now. */
  protected clearLedgers(): void {
    const bus = this.link();
    if (bus) clearLedgers(bus);
  }

  private plant(id: string): DevicePhysicsState | null {
    return devicePhysics(this.host.devices[id]) ?? null;
  }

  /** The hub and every member that is switched on; null while the bus is off or has no one to link. */
  private present(): Linked | null {
    const { devicesEnabled } = this.host;
    if (!this.enabled || devicesEnabled[AC_HUB.device] === false) return null;
    const hub = this.plant(AC_HUB.device);
    const members = this.seats.flatMap((seat) => {
      const state = devicesEnabled[seat.member.id] === false ? null : this.plant(seat.member.id);
      return state ? [{ ...seat, state }] : [];
    });
    return hub && members.length ? { hub, members } : null;
  }

  /** Bring the plants in line with who is on the bus: newcomers join, the rest are handed back. */
  protected link(): Linked | null {
    const bus = this.present();
    this.release(bus);
    if (!bus) return null;
    // A plant without the scale is new, reset, or restored from an unlinked snapshot.
    const all = !isLinked(bus.hub, AC_HUB);
    const joining = bus.members.filter((m) => all || !isLinked(m.state, m.port));
    if (all) joinHub(bus.hub);
    for (const { member, state } of joining) member.join(state, bus.hub);
    if (joining.length) {
      setClock(bus);
      clearLedgers(bus);
    }
    for (const state of [bus.hub, ...bus.members.map((m) => m.state)]) state._busOwned = true;
    return bus;
  }

  /** Hand back every linked plant that is not in `bus` (null: all of them). */
  private release(bus: Linked | null): void {
    const hub = this.plant(AC_HUB.device);
    for (const { member, port } of this.seats) {
      if (bus?.members.some((m) => m.member === member)) continue;
      const state = this.plant(member.id);
      if (!state || !(state._busOwned || isLinked(state, port))) continue;
      state._busOwned = false;
      setField(state, port.clockKey, null);
      if (hub) setField(hub, port.hubKey!, 0);
      member.leave(state, hub);
    }
    if (bus || !hub || !(hub._busOwned || isLinked(hub, AC_HUB))) return;
    hub._busOwned = false;
    setField(hub, AC_HUB.clockKey, null);
    for (const { port } of this.seats) setField(hub, port.hubKey!, 0);
    leaveHub(hub);
  }
}

function clearLedgers({ hub, members }: Linked): void {
  clearHubLedger(hub);
  for (const { member, state } of members) member.clearLedger(state);
}

/** One scale for everyone: the slowest any member asks for. */
function setClock({ hub, members }: Linked): number {
  const scale = Math.min(...members.map((m) => m.member.clockScale(m.state)));
  setField(hub, AC_HUB.clockKey, scale);
  for (const { state, port } of members) setField(state, port.clockKey, scale);
  return scale;
}

/** Everything one batch holds constant: who does what, the clock, the sky, each port's power. */
function prepareBatch(bus: Linked, labS: number, drive: number): void {
  const { hub, members } = bus;
  for (const { member, state } of members) member.plan?.(state, hub);
  const frame: BusFrame = {
    hour: field(hub, 'homeSolarHour'),
    clarity: hub.homeSolarSkySetpoint ?? clarityFromDrive(drive),
    holdS: labS * setClock(bus)
  };
  for (const { member, state, port } of members) {
    const w = member.powerW(state, frame);
    // The hub keeps the size; the role is the sign, so a port cannot run backwards.
    setField(hub, port.hubKey!, Math.max(0, port.role === 'source' ? w : -w));
  }
}
