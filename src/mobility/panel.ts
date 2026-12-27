/**
 * Home ↔ scooter energy panel (ADR-0023): two live Sankeys, the kWh ledger
 * that spells them out, and the no-grid commute. Not modal: the benches stay in
 * view and keep running. Part of the lazy ./install chunk. Everything here is
 * simulated, and says so.
 */
import { onFrame } from '../frame-clock';
import { CHALLENGE, CHALLENGE_STATE, challengeProgress } from './challenge';
import { button, clockText, h, setText } from './dom';
import { FlowChart, HOUSE_CHART, SCOOTER_CHART, SOURCE_COLOR } from './flow-chart';
import { ledgerPower, mobilityLedger, type LedgerFlow, type MobilityLedger } from './ledger';
import type { MobilityNetwork, MobilityPair } from './network';

const REPAINT_HZ = 4;
const CHART_HEIGHT = 230;

export const formatW = (v: number): string => `${Math.round(v).toLocaleString('en-US')} W`;

/** Three decimals is a watt-hour; the bookkeeping error is far below one, so it gets its own form. */
export function formatKwh(v: number): string {
  if (Math.abs(v) < 5e-4) return Math.abs(v) < 5e-7 ? '0 kWh' : `${(v * 1000).toFixed(3)} Wh`;
  return `${v.toFixed(3)} kWh`;
}

type View = 'now' | 'total';

interface Row {
  flow: LedgerFlow;
  now: HTMLTableCellElement;
  total: HTMLTableCellElement;
}

export function challengeText(pair: MobilityPair): { state: string; detail: string } {
  const p = challengeProgress(pair);
  const need = `${(CHALLENGE.scooterSoc * 100).toFixed(0)} %`;
  const done = `${p.km.toFixed(1)} of ${CHALLENGE.km} km · ${(p.gridKwh * 1000).toFixed(0)} Wh of grid energy · battery ${(p.soc * 100).toFixed(0)} % (needs ${need})`;
  switch (pair.scooter.scooterChallenge) {
    case CHALLENGE_STATE.RUNNING:
      return { state: 'Running', detail: `${done} · ${Math.max(0, CHALLENGE.hours - p.hours).toFixed(1)} h left` };
    case CHALLENGE_STATE.WON:
      return { state: '✓ Done', detail: `${done}. Every watt-hour came from your roof, your battery or the deck.` };
    case CHALLENGE_STATE.LOST:
      return { state: '✕ Not this time', detail: `${done}. ${lostReason(p)}` };
    default:
      return { state: '', detail: '' };
  }
}

function lostReason(p: ReturnType<typeof challengeProgress>): string {
  if (p.fuelG > 0) return 'The petrol generator burned fuel.';
  if (p.gridKwh > CHALLENGE.gridKwh) {
    return 'The home battery was empty while the scooter charged, so the grid stepped in. Look at when it charged and what else the house was using.';
  }
  return p.km < CHALLENGE.km - 0.05 ? 'The day ended before both legs were ridden.' : 'The day ended before it was charged again.';
}

export class MobilityPanel {
  private readonly root = h('section', { className: 'mobility-panel', id: 'mobility-panel', hidden: true, tabIndex: -1 });
  private readonly charts: FlowChart[] = [];
  private readonly rows: Row[] = [];
  private readonly hover = h('output', { className: 'mobility-hover' });
  private readonly summary = h('p', { className: 'mobility-summary' });
  private readonly when = h('span', { className: 'mobility-when' });
  private readonly challengeState = h('strong', {});
  private readonly challengeDetail = h('span', {});
  private readonly challengeBtn = button('Start the challenge', () => this.toggleChallenge());
  private readonly resetBtn = button('Reset ledger', () => { this.net.resetLedger(); this.repaint(); },
    'Start counting again from zero (this also ends the challenge)');
  private readonly viewButtons: Record<View, HTMLButtonElement>;
  private view: View = 'now';
  private last: MobilityLedger | null = null;
  private power = new Map<string, number>();
  private off: (() => void) | null = null;
  private opener: HTMLElement | null = null;

  constructor(private readonly net: MobilityNetwork) {
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-labelledby', 'mobility-title');
    this.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      this.close();
    });

    const close = h('button', { type: 'button', className: 'mobility-close', textContent: '×' });
    close.setAttribute('aria-label', 'Close the energy panel (Esc)');
    close.addEventListener('click', () => this.close());

    this.viewButtons = {
      now: button('Now (W)', () => this.setView('now'), 'Power, averaged since the last repaint'),
      total: button('Total (kWh)', () => this.setView('total'), 'Energy since the ledger was last reset')
    };
    const views = h('div', { className: 'mobility-views' }, this.viewButtons.now, this.viewButtons.total);
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'What the ribbons show');

    this.challengeState.setAttribute('role', 'status');
    this.root.append(
      h('header', { className: 'mobility-head' },
        h('h2', { id: 'mobility-title', textContent: 'Home and scooter energy' }),
        h('span', { className: 'mobility-chip', textContent: 'Simulated, not metrology' }), this.when, close),
      h('section', { className: 'mobility-challenge' },
        h('h3', { textContent: `Challenge: commute ${CHALLENGE.km} km using no grid energy` }),
        h('p', {
          textContent: `A grey day from ${clockText(CHALLENGE.startHour)}, home battery at ${CHALLENGE.homeSoc * 100} %, scooter at ${CHALLENGE.scooterSoc * 100} %. `
            + 'Ride to work and back, and have it charged to where it started within a day, without the grid supplying any of it. '
            + 'Your levers are the bench setpoints: when you leave and return, when it charges and how fast you ride (e-scooter), and the house load (home solar).'
        }),
        h('div', { className: 'mobility-row' }, this.challengeBtn, this.challengeState, this.challengeDetail)),
      h('div', { className: 'mobility-row' }, views, this.legend()),
      this.hover
    );
    this.build();
  }

  private legend(): HTMLElement {
    const names = { solar: 'Solar', home: 'Home battery', grid: 'Grid', scooter: 'Scooter', other: 'Other' } as const;
    return h('div', { className: 'mobility-legend' }, ...Object.entries(names).map(([key, name]) => {
      const swatch = h('i');
      swatch.style.background = SOURCE_COLOR[key as keyof typeof names];
      return h('span', {}, swatch, name);
    }));
  }

  private build(): void {
    const pair = this.net.pair();
    if (!pair) return;
    const books = mobilityLedger(pair);
    const say = (text: string): void => setText(this.hover, text || 'Point at a ribbon for its value, or read the ledger below.');
    say('');
    this.charts.push(
      new FlowChart(HOUSE_CHART, 'The house', books.house, say),
      new FlowChart(SCOOTER_CHART, 'The scooter', books.scooter, say)
    );
    this.root.append(
      ...this.charts.map((c) => c.el),
      this.summary,
      h('div', { className: 'mobility-row' }, h('h3', { textContent: 'Ledger' }), this.resetBtn),
      this.table('The house', books.house),
      this.table('The scooter', books.scooter),
      h('p', {
        className: 'mobility-foot',
        textContent: 'Solar and battery power on the AC bus is shared between the house and the charger in proportion to what each draws. '
          + 'The scooter’s own battery also counts its speed and its height on the route. '
          + 'Regen is energy the scooter had already counted, coming back, so it is not added to what goes in.'
      })
    );
  }

  private table(title: string, flows: readonly LedgerFlow[]): HTMLElement {
    const cell = (tag: 'th' | 'td', text = ''): HTMLTableCellElement => h(tag, { textContent: text });
    const col = (text: string): HTMLTableCellElement => {
      const th = cell('th', text);
      th.scope = 'col';
      return th;
    };
    const body = h('tbody', {});
    for (const flow of flows) {
      const name = cell('th', flow.label);
      name.scope = 'row';
      const row: Row = { flow, now: cell('td'), total: cell('td') };
      body.append(h('tr', { className: flow.note ? 'mobility-aside' : '' }, name, row.now, row.total));
      this.rows.push(row);
    }
    return h('table', { className: 'mobility-table' },
      h('caption', { textContent: title }),
      h('thead', {}, h('tr', {}, col('Flow'), col('Now'), col('Total'))),
      body);
  }

  open(): void {
    this.opener = document.activeElement as HTMLElement | null;
    if (!this.charts.length) this.build();
    if (!this.root.isConnected) document.body.append(this.root);
    this.root.hidden = false;
    this.off ??= onFrame(() => this.repaint(), { hz: REPAINT_HZ });
    this.setView(this.view);
    this.root.focus();
  }

  close(): void {
    this.off?.();
    this.off = null;
    this.last = null;
    this.root.hidden = true;
    this.opener?.focus();
  }

  private setView(view: View): void {
    this.view = view;
    for (const [v, b] of Object.entries(this.viewButtons)) b.setAttribute('aria-pressed', String(v === view));
    this.repaint();
  }

  private toggleChallenge(): void {
    if (this.net.pair()?.scooter.scooterChallenge === CHALLENGE_STATE.RUNNING) this.net.stopChallenge();
    else this.net.startChallenge();
    this.repaint();
  }

  private repaint(): void {
    const pair = this.net.pair();
    this.challengeBtn.disabled = this.resetBtn.disabled = !pair;
    if (!pair) {
      setText(this.when, this.charts.length ? 'Not linked: these are the last readings' : 'Not linked: switch both benches on');
      return;
    }
    if (!this.charts.length) this.build();
    const books = mobilityLedger(pair);
    const power = ledgerPower(this.last, books);
    if (power) this.power = power;
    // Paused (no time passed): the last reading still stands. A rewind or a reset starts over.
    else if (this.last && (books.epoch !== this.last.epoch || books.simHours < this.last.simHours)) this.power = new Map();
    if (!this.last || books.simHours !== this.last.simHours || books.epoch !== this.last.epoch) this.last = books;

    const all = [...books.house, ...books.scooter];
    const totals = new Map(all.map((f) => [f.id, f.kwh]));
    const reading = this.view === 'now'
      ? { values: this.power, format: formatW, unit: 'W' }
      : { values: totals, format: formatKwh, unit: 'kWh' };
    const width = Math.max(300, this.root.clientWidth - 28);
    for (const chart of this.charts) chart.paint(reading, width, CHART_HEIGHT);

    for (const { flow, now, total } of this.rows) {
      setText(now, formatW(this.power.get(flow.id) ?? 0));
      setText(total, formatKwh(totals.get(flow.id) ?? 0));
    }

    setText(this.when, `Day ${(pair.home.homeSolarDay ?? 0) + 1}, ${clockText(pair.home.homeSolarHour ?? 0)}`);
    const get = (id: string): number => totals.get(id) ?? 0;
    const wall = get('pvScooter') + get('batteryScooter') + get('gridScooter');
    const own = get('deck') + get('regen');
    setText(this.summary, `${books.km.toFixed(1)} km so far. The house supplied ${formatKwh(wall)} to the scooter, ${formatKwh(get('gridScooter'))} of it from the grid. `
      + `Deck solar and regen gave the scooter ${formatKwh(own)} that the house did not have to.`);

    const challenge = challengeText(pair);
    setText(this.challengeState, challenge.state);
    setText(this.challengeDetail, challenge.detail);
    setText(this.challengeBtn, challenge.state === 'Running' ? 'Stop the challenge' : challenge.state ? 'Try again' : 'Start the challenge');
  }
}
