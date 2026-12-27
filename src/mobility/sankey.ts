/**
 * Layered Sankey geometry (ADR-0023): boxes in fixed columns, ribbons whose
 * thickness is the value. Pure numbers and path strings; ./flow-chart.ts draws them.
 *
 * A flow that passes a column gets a lane of its own there, so it never runs
 * behind a box it has nothing to do with.
 */

export interface SankeyFlow {
  id: string;
  from: string;
  to: string;
  value: number;
}

export interface SankeySpec {
  /**
   * Top-to-bottom contents of each column: a node id, or a flow id for a flow
   * passing through. Ribbons leave and enter a box in that same order.
   */
  columns: readonly (readonly string[])[];
  /** `from === to` is a loop: out of the right side, under the diagram, back into the left. */
  flows: readonly SankeyFlow[];
}

export interface SankeyBox {
  width: number;
  height: number;
  /** Room for labels outside the first and last column, px. */
  marginX: number;
  /** Between a box and its neighbour in the column, px (its label needs it too). */
  gap: number;
  /** Between two lanes of flows passing through, px. */
  laneGap: number;
  nodeWidth: number;
  /** Value that fills the height left over by the gaps. */
  full: number;
}

export interface SankeyNodeShape {
  id: string;
  x: number;
  y: number;
  height: number;
  column: number;
}

export interface SankeyLayout {
  nodes: SankeyNodeShape[];
  /** Ribbon outline by flow id; absent when the flow is zero. */
  ribbons: Map<string, string>;
}

/** A ribbon thinner than this would vanish, so it is drawn this thick; the table has the number. */
const MIN_RIBBON_PX = 1;
/** …and below this it is nothing: rounding dust, not a flow. */
const NOTHING_PX = 1e-3;
/** Between the boxes and a loop's return path under them, px. */
const LOOP_DROP_PX = 4;

const px = (v: number): string => v.toFixed(1);

/** An S-shaped band from (x0, y0) to (x1, y1), `t` thick at both ends. */
function band(x0: number, y0: number, x1: number, y1: number, t: number): string {
  const c = (x0 + x1) / 2;
  return `M${px(x0)} ${px(y0)}C${px(c)} ${px(y0)} ${px(c)} ${px(y1)} ${px(x1)} ${px(y1)}`
    + `v${px(t)}C${px(c)} ${px(y1 + t)} ${px(c)} ${px(y0 + t)} ${px(x0)} ${px(y0 + t)}Z`;
}

export function layoutSankey({ columns, flows }: SankeySpec, box: SankeyBox): SankeyLayout {
  const byId = new Map(flows.map((f) => [f.id, f]));
  const columnOf = new Map<string, number>();
  columns.forEach((ids, c) => ids.forEach((id) => { if (!byId.has(id)) columnOf.set(id, c); }));
  /** Space above entry `i` of a column. */
  const gapAbove = (ids: readonly string[], i: number): number =>
    (i === 0 ? 0 : byId.has(ids[i]) && byId.has(ids[i - 1]) ? box.laneGap : box.gap);
  const gaps = (ids: readonly string[]): number => ids.reduce((t, _, i) => t + gapAbove(ids, i), 0);
  const scale = Math.max(0, box.height - Math.max(...columns.map(gaps))) / Math.max(box.full, 1e-12);
  const thickness = (f: SankeyFlow): number => (f.value * scale > NOTHING_PX ? Math.max(MIN_RIBBON_PX, f.value * scale) : 0);
  const sum = (list: readonly SankeyFlow[]): number => list.reduce((t, f) => t + thickness(f), 0);

  const x = (c: number): number =>
    box.marginX + (c * (box.width - 2 * box.marginX - box.nodeWidth)) / Math.max(1, columns.length - 1);

  // Heights, then each column stacked and centred.
  const nodes: SankeyNodeShape[] = [];
  const top = new Map<string, number>();
  columns.forEach((ids, column) => {
    const heights = ids.map((id) => {
      const flow = byId.get(id);
      return flow
        ? thickness(flow)
        : Math.max(sum(flows.filter((f) => f.from === id)), sum(flows.filter((f) => f.to === id)));
    });
    const used = heights.reduce((a, b) => a + b, 0) + gaps(ids);
    let y = Math.max(0, (box.height - used) / 2);
    ids.forEach((id, i) => {
      y += gapAbove(ids, i);
      top.set(id, y);
      if (!byId.has(id)) nodes.push({ id, x: x(column), y, height: heights[i], column });
      y += heights[i];
    });
  });

  // Where each ribbon meets its boxes: in the vertical order of what is at the other end.
  const lane = (f: SankeyFlow, column: number): string =>
    (columns[column]?.includes(f.id) ? f.id : columnOf.get(f.from) === column ? f.from : f.to);
  const port = (nodeId: string, side: 'from' | 'to'): Map<string, number> => {
    const column = columnOf.get(nodeId)!;
    const next = side === 'from' ? column + 1 : column - 1;
    const order = flows
      .filter((f) => f[side] === nodeId)
      .map((f) => ({ f, loop: f.from === f.to, at: columns[next]?.indexOf(lane(f, next)) ?? 0 }))
      .sort((a, b) => Number(a.loop) - Number(b.loop) || a.at - b.at);
    let y = top.get(nodeId)!;
    const out = new Map<string, number>();
    for (const { f } of order) {
      out.set(f.id, y);
      y += thickness(f);
    }
    return out;
  };
  const outs = new Map([...columnOf.keys()].map((id) => [id, port(id, 'from')]));
  const ins = new Map([...columnOf.keys()].map((id) => [id, port(id, 'to')]));

  const ribbons = new Map<string, string>();
  for (const f of flows) {
    const t = thickness(f);
    if (!t) continue;
    const a = columnOf.get(f.from)!;
    const b = columnOf.get(f.to)!;
    const y0 = outs.get(f.from)!.get(f.id)!;
    const y1 = ins.get(f.to)!.get(f.id)!;
    const xOut = x(a) + box.nodeWidth;
    if (a === b) {
      ribbons.set(f.id, loop(xOut, y0, x(a), y1, t, box.height));
      continue;
    }
    let path = '';
    let fromX = xOut;
    let fromY = y0;
    for (let c = a + 1; c <= b; c++) {
      const y = c === b ? y1 : top.get(f.id)!;
      path += band(fromX, fromY, x(c), y, t);
      // Straight through the lane, as wide as a box.
      if (c < b) path += `M${px(x(c))} ${px(y)}h${px(box.nodeWidth)}v${px(t)}h${px(-box.nodeWidth)}Z`;
      fromX = x(c) + box.nodeWidth;
      fromY = y;
    }
    ribbons.set(f.id, path);
  }
  return { nodes, ribbons };
}

/** Out of the right side, round the bottom and back into the left. */
function loop(xOut: number, yOut: number, xIn: number, yIn: number, t: number, bottom: number): string {
  const base = bottom + LOOP_DROP_PX;
  const reach = 18 + t;
  const outer = base + t;
  return `M${px(xOut)} ${px(yOut)}`
    + `C${px(xOut + reach + t)} ${px(yOut)} ${px(xOut + reach + t)} ${px(outer)} ${px(xOut)} ${px(outer)}`
    + `H${px(xIn)}`
    + `C${px(xIn - reach - t)} ${px(outer)} ${px(xIn - reach - t)} ${px(yIn)} ${px(xIn)} ${px(yIn)}`
    + `v${px(t)}`
    + `C${px(xIn - reach)} ${px(yIn + t)} ${px(xIn - reach)} ${px(base)} ${px(xIn)} ${px(base)}`
    + `H${px(xOut)}`
    + `C${px(xOut + reach)} ${px(base)} ${px(xOut + reach)} ${px(yOut + t)} ${px(xOut)} ${px(yOut + t)}Z`;
}

/** The next 1 / 2 / 5 × 10ⁿ at or above `v`: a scale that holds still while the values move. */
export function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  return (m <= 1 + 1e-9 ? 1 : m <= 2 + 1e-9 ? 2 : m <= 5 + 1e-9 ? 5 : 10) * p;
}
