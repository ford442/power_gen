/**
 * Two Sankeys of the home AC bus (ADR-0023): the house, and the scooter at its
 * own, stated scale — a scooter's day is about a hundredth of a house's, so on
 * one scale its flows would all be hairlines.
 *
 * Colour says whose energy it was, in the analysis panel's validated dark slots
 * (yellow solar, green home battery, blue grid, orange scooter; grey for the
 * rest), never alone: every box is named and carries its number, and the ledger
 * table beside the chart is the text alternative.
 */
import { loadPorts } from '../devices/ac-ports';
import { setAttr, setText } from './dom';
import { flowId, generators, supplies, type EnergySource, type LedgerFlow } from './ledger';
import { layoutSankey, niceCeil, type SankeySpec } from './sankey';

const NS = 'http://www.w3.org/2000/svg';

/** SERIES_COLORS of src/analysis/analysis-panel.ts, on the same #0a1420 surface. */
export const SOURCE_COLOR: Readonly<Record<EnergySource, string>> = {
  solar: '#c98500',
  home: '#199e70',
  grid: '#3987e5',
  scooter: '#d95926',
  other: '#8fa9b1'
};

interface NodeSpec {
  label: string;
  /** The box takes this colour when it stands for one source. */
  source?: EnergySource;
  /** Label above the box instead of beside it (a middle column). */
  above?: true;
}

interface ChartSpec {
  /** Box ids and flow ids share these lists, so no box may be named like a flow. */
  columns: readonly (readonly string[])[];
  ends: Readonly<Record<string, readonly [from: string, to: string]>>;
  nodes: Readonly<Record<string, NodeSpec>>;
  loopRoom: number;
}

/** Generators and grid → battery → what uses it; a box per `acPort` in the catalog. */
export function houseChart(): ChartSpec {
  const made = generators();
  const loads = loadPorts();
  const at = (ledger: string): string => (ledger === 'Battery' || ledger === 'Grid' ? ledger.toLowerCase() : `source:${ledger}`);
  const ends: Record<string, readonly [string, string]> = {};
  const toLoads = (from: string): void => {
    ends[flowId(from, 'House')] = [at(from), 'house'];
    for (const p of loads) ends[flowId(from, p.ledger)] = [at(from), `load:${p.ledger}`];
  };
  for (const { ledger } of made) {
    ends[flowId(ledger, 'Grid')] = [at(ledger), 'export'];
    toLoads(ledger);
    ends[flowId(ledger, 'Battery')] = [at(ledger), 'battery'];
  }
  toLoads('Battery');
  toLoads('Grid');
  /** Flows that pass the middle column on their way from this box. */
  const past = (from: string): string[] => Object.keys(ends).filter((id) => ends[id][0] === from && ends[id][1] !== 'battery');
  return {
    columns: [
      [...made.map((s) => at(s.ledger)), 'grid'],
      [...made.flatMap((s) => past(at(s.ledger))), 'battery', ...past('grid')],
      ['export', 'house', ...loads.map((p) => `load:${p.ledger}`)]
    ],
    ends,
    nodes: {
      ...Object.fromEntries(made.map((s) => [at(s.ledger), { label: s.label, source: s.source }])),
      grid: { label: 'From the grid', source: 'grid' },
      battery: { label: 'Home battery', source: 'home', above: true },
      export: { label: 'To the grid' },
      house: { label: 'House' },
      ...Object.fromEntries(loads.map((p) => [`load:${p.ledger}`, { label: p.box }]))
    },
    loopRoom: 0
  };
}

/** What the charger delivered, by origin, and what the scooter did with it. */
export function scooterChart(): ChartSpec {
  const via = supplies().map((f) => ({ ...f, id: `via${f.ledger}`, box: `by:${f.ledger}` }));
  return {
    columns: [
      [...via.map((f) => f.box), 'deckSolar', 'extra', 'store'],
      ['scooter'],
      ['drag', 'warmth', 'refill']
    ],
    ends: {
      ...Object.fromEntries(via.map((f) => [f.id, [f.box, 'scooter'] as const])),
      deck: ['deckSolar', 'scooter'],
      generator: ['extra', 'scooter'],
      packOut: ['store', 'scooter'],
      road: ['scooter', 'drag'],
      heat: ['scooter', 'warmth'],
      packIn: ['scooter', 'refill'],
      regen: ['scooter', 'scooter']
    },
    nodes: {
      ...Object.fromEntries(via.map((f) => [f.box, { label: `Charger: ${f.ledger === 'Battery' ? 'battery' : f.label.toLowerCase()}`, source: f.source }])),
      deckSolar: { label: 'Deck solar', source: 'solar' },
      extra: { label: 'Extra generator', source: 'other' },
      store: { label: 'Its own battery', source: 'scooter' },
      scooter: { label: 'Scooter', source: 'scooter', above: true },
      drag: { label: 'Road and air' },
      warmth: { label: 'Heat' },
      refill: { label: 'Into its battery' }
    },
    loopRoom: 44
  };
}

export const HOUSE_CHART = houseChart();
export const SCOOTER_CHART = scooterChart();

const GAP = 26;
const LANE_GAP = 6;
const NODE_W = 10;
const TOP = 26;

export interface ChartReading {
  /** Value by flow id, in `unit`. */
  values: ReadonlyMap<string, number>;
  format(v: number): string;
  unit: string;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

export class FlowChart {
  readonly el = document.createElement('figure');
  private readonly root = svg('svg', { role: 'img' });
  private readonly caption = document.createElement('figcaption');
  private readonly ribbons = new Map<string, SVGPathElement>();
  private readonly boxes = new Map<string, { rect: SVGRectElement; name: SVGTextElement; value: SVGTextElement }>();
  private reading: ChartReading | null = null;
  private hovered: string | null = null;

  constructor(
    private readonly spec: ChartSpec,
    private readonly title: string,
    private readonly flows: readonly LedgerFlow[],
    private readonly onHover: (text: string) => void
  ) {
    this.el.className = 'mobility-chart';
    setAttr(this.root, 'aria-label', `${title}: energy flows. Every value is in the ledger table below.`);
    for (const f of flows) {
      if (!spec.ends[f.id]) continue;
      const path = svg('path', { fill: SOURCE_COLOR[f.source], class: 'mobility-ribbon' });
      path.addEventListener('pointerenter', () => { this.hovered = f.id; this.sayHover(); });
      path.addEventListener('pointerleave', () => { this.hovered = null; this.onHover(''); });
      this.ribbons.set(f.id, path);
      this.root.append(path);
    }
    for (const [id, node] of Object.entries(spec.nodes)) {
      const rect = svg('rect', { width: String(NODE_W), rx: '2', fill: node.source ? SOURCE_COLOR[node.source] : '#9fbcc4' });
      const name = svg('text', { class: 'mobility-node' });
      const value = svg('text', { class: 'mobility-node-value' });
      name.textContent = node.label;
      this.boxes.set(id, { rect, name, value });
      this.root.append(rect, name, value);
    }
    this.el.append(this.caption, this.root);
  }

  private sayHover(): void {
    const flow = this.flows.find((f) => f.id === this.hovered);
    if (flow && this.reading) this.onHover(`${flow.label}: ${this.reading.format(this.reading.values.get(flow.id) ?? 0)}`);
  }

  paint(reading: ChartReading, width: number, height: number): void {
    this.reading = reading;
    const flows = Object.entries(this.spec.ends)
      .map(([id, [from, to]]) => ({ id, from, to, value: Math.max(0, reading.values.get(id) ?? 0) }));
    const spec: SankeySpec = { columns: this.spec.columns, flows };
    const total = (id: string): number => {
      const sum = (side: 'from' | 'to'): number => flows.reduce((t, f) => t + (f[side] === id ? f.value : 0), 0);
      return Math.max(sum('from'), sum('to'));
    };
    const byFlow = new Map(flows.map((f) => [f.id, f.value]));
    const full = niceCeil(Math.max(...this.spec.columns.map((ids) => ids.reduce((t, id) => t + (byFlow.get(id) ?? total(id)), 0))));
    const marginX = Math.min(118, width * 0.29);
    const { nodes, ribbons } = layoutSankey(spec, { width, height, marginX, gap: GAP, laneGap: LANE_GAP, nodeWidth: NODE_W, full });

    const outer = height + TOP + this.spec.loopRoom;
    setAttr(this.root, 'viewBox', `0 ${-TOP} ${width} ${outer}`);
    setAttr(this.root, 'width', String(width));
    setAttr(this.root, 'height', String(outer));
    setText(this.caption, `${this.title} — full height ${full.toLocaleString('en-US')} ${reading.unit}`);

    for (const [id, path] of this.ribbons) setAttr(path, 'd', ribbons.get(id) ?? '');
    for (const n of nodes) {
      const box = this.boxes.get(n.id)!;
      setAttr(box.rect, 'x', n.x.toFixed(1));
      setAttr(box.rect, 'y', n.y.toFixed(1));
      setAttr(box.rect, 'height', Math.max(1.5, n.height).toFixed(1));
      const above = this.spec.nodes[n.id].above;
      const last = n.column === this.spec.columns.length - 1;
      const x = above ? n.x + NODE_W / 2 : last ? n.x + NODE_W + 6 : n.x - 6;
      const y = above ? n.y - 17 : n.y + n.height / 2 - 2;
      for (const [text, dy] of [[box.name, 0], [box.value, 12]] as const) {
        setAttr(text, 'x', x.toFixed(1));
        setAttr(text, 'y', (y + dy).toFixed(1));
        setAttr(text, 'text-anchor', above ? 'middle' : last ? 'start' : 'end');
      }
      setText(box.value, reading.format(total(n.id)));
    }
    if (this.hovered) this.sayHover();
  }
}
