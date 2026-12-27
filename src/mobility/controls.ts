/**
 * The link's controls in the operator panel (ADR-0023): park and charge, the
 * commute, the books, and the button that opens the energy panel. Buttons only
 * call the bus; the lines are repainted from the plants off the frame clock.
 */
import { TRIP, isRiding, legProgressM } from '../devices/quanta/commute-route';
import { onFrame } from '../frame-clock';
import { button, clockText, h, setText } from './dom';
import { CHARGER, MOBILITY_CLOCK, chargeAllowed, mobilityPlan, type MobilityNetwork, type MobilityPair } from './network';
import { MobilityPanel } from './panel';
import { installMobilityStyles } from './styles';

const HOST_ID = 'homeMobilityHost';

let panel: MobilityPanel | null = null;
let bus: MobilityNetwork | null = null;

export function openMobilityPanel(): void {
  if (!bus) return;
  installMobilityStyles();
  panel ??= new MobilityPanel(bus);
  panel.open();
}

/** One sentence: where the scooter is and what it is doing. */
export function scooterStatus({ home, scooter }: MobilityPair): string {
  const hour = home.homeSolarHour ?? 0;
  const soc = `${((scooter.scooterSoc ?? 0) * 100).toFixed(0)} %`;
  const plan = mobilityPlan(scooter);
  const mode = scooter.scooterTripMode ?? TRIP.HOME;
  if (isRiding(mode)) {
    const km = legProgressM(mode, scooter.scooterRouteM ?? 0) / 1000;
    return `Riding ${mode === TRIP.OUT ? 'to work' : 'home'}: ${Math.max(0, km).toFixed(1)} of 10 km, battery ${soc}.`;
  }
  if (mode === TRIP.AWAY) {
    const back = scooter.scooterSchedule ? ` until ${clockText(plan.returnHour)}` : '';
    return `Parked at work in the sun${back}, battery ${soc}.`;
  }
  if (!scooter.scooterPlugged) return `At home, unplugged, battery ${soc}.`;
  if ((scooter.scooterChargerW ?? 0) > 0) {
    return `At home, charging at ${(home.homeSolarScooterW ?? 0).toFixed(0)} W from the house, battery ${soc}.`;
  }
  return chargeAllowed(scooter, hour)
    ? `At home, plugged in and full, battery ${soc}.`
    : `At home, plugged in, waiting to charge from ${clockText(plan.chargeFromHour ?? 0)}, battery ${soc}.`;
}

export function mountMobilityControls(net: MobilityNetwork): void {
  bus = net;
  const host = document.getElementById(HOST_ID);
  if (!host) return;
  installMobilityStyles();

  const status = h('div', { className: 'mobility-status' });
  const clock = h('div', { className: 'mobility-note' });
  const park = button('Park & charge', () => net.parkAndCharge(),
    `Ride home if it is out, plug in and charge now (${CHARGER.currentA} A, ${CHARGER.voltageV} V, ${CHARGER.efficiency * 100} % efficient)`);
  const unplug = button('Unplug', () => net.unplug(), 'Stop charging and leave it unplugged');
  const ride = button('Ride to work', () => net.ride(), 'Start the next 10 km now');
  const flows = button('Energy flows', () => openMobilityPanel(), 'Live energy flows, the kWh ledger and the 20 km challenge');
  flows.setAttribute('aria-haspopup', 'dialog');
  const daily = h('input', { type: 'checkbox', id: 'homeMobilityDaily' });
  daily.addEventListener('change', () => net.setSchedule(daily.checked));

  host.replaceChildren(
    status,
    clock,
    h('div', { className: 'mobility-row' }, park, unplug),
    h('div', { className: 'mobility-row' }, ride, flows),
    h('label', { className: 'mobility-check' }, daily, ' Commute every day (times are e-scooter setpoints)')
  );

  const paint = (): void => {
    const pair = net.pair();
    for (const b of [park, unplug, ride, daily]) b.disabled = !pair;
    if (!pair) {
      setText(status, 'Not linked: switch both benches on to link them.');
      setText(clock, '');
      return;
    }
    const { home, scooter } = pair;
    const mode = scooter.scooterTripMode ?? TRIP.HOME;
    setText(status, `Day ${(home.homeSolarDay ?? 0) + 1}, ${clockText(home.homeSolarHour ?? 0)}. ${scooterStatus(pair)}`);
    setText(clock, net.running()
      ? `Clock: ${home.homeSolarClockScale}× (${MOBILITY_CLOCK.parked}× parked, ${MOBILITY_CLOCK.riding}× riding, the same for both benches).`
      : 'Paused while another bench is in focus.');
    setText(ride, mode === TRIP.HOME || mode === TRIP.OUT ? 'Ride to work' : 'Ride home');
    ride.disabled = isRiding(mode);
    unplug.disabled = !scooter.scooterPlugged;
    daily.checked = !!scooter.scooterSchedule;
  };
  paint();
  onFrame(() => { if (net.couplingEnabled) paint(); }, { hz: 4 });
}
