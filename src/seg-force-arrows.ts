/**
 * Force arrows on one SEG roller per ring: the magnetic pull toward the axis,
 * the centrifugal load outward, and what is left. Drawn on a 2-D canvas over
 * the scene from the camera's own matrix, so both renderers get the same ones.
 *
 * Loaded with the ring panel on the first SEG focus; drawn only while
 * `session.segForces` is on. All values are the plant's (physics/seg-hold.ts).
 */
import { segRingHolds } from './physics/seg-hold';
import type { SegPlantState } from './physics/seg-roller-plant';
import { ringOrbitAngle, rollerBaseAngle } from './seg-kinematics';
import type { SegLayout } from './devices/types';

export type SegForceKind = 'pull' | 'load' | 'net';

/** `label` for the panel's key, `short` for the tag at the arrow. */
export const SEG_FORCE_STYLE: Record<SegForceKind, { color: string; label: string; short: string }> = {
  pull: { color: '#5dffa0', label: 'Pull of the magnets', short: 'pull' },
  load: { color: '#ffb347', label: 'Load (centrifugal)', short: 'load' },
  net: { color: '#ffffff', label: 'Net force', short: 'net' }
};

export interface SegForceArrow {
  kind: SegForceKind;
  ring: number;
  /** Newton, always positive; the arrow says which way. */
  forceN: number;
  /** SEG-local scene units. */
  from: [number, number, number];
  to: [number, number, number];
  /** Longer than the longest arrow drawn: the label has the true value. */
  cut: boolean;
}

/** The strongest pull is drawn this many roller diameters long, and nothing longer than LONGEST times that. */
const PULL_DIAMETERS = 1.1;
const LONGEST = 1.7;
/** Below this share of the strongest pull there is no arrow, only noise. */
const SMALLEST = 0.02;

export const forceText = (n: number): string => {
  const k = Math.abs(n) / 1000;
  const text = k >= 100 ? k.toFixed(0) : k >= 10 ? k.toFixed(1) : k.toFixed(2);
  // No minus sign in front of a value that rounds to nothing.
  return `${n < 0 && Number(text) !== 0 ? '−' : ''}${text} kN`;
};

/** The marked roller of a ring: a third of a turn from the next ring's at phase 0, so the arrows do not pile up. */
export const markedRoller = (ring: { count: number; index: number }): number => Math.round(ring.count * ring.index / 3) % ring.count;

/** The arrows for a plant state, on one roller of every ring. Pure. */
export function segForceArrows(state: SegPlantState, layout: SegLayout, phase: number): SegForceArrow[] {
  const holds = segRingHolds(state);
  const strongest = Math.max(...holds.map((h) => Math.abs(h.pullN)), 1e-9);
  const out: SegForceArrow[] = [];
  layout.rings.forEach((ring, i) => {
    const h = holds[i];
    if (!h) return;
    const ws = layout.worldScale;
    const a = rollerBaseAngle(ring, markedRoller(ring)) + ringOrbitAngle(ring, phase);
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const R = ring.orbitRadiusM * ws;
    const unit = PULL_DIAMETERS * ring.rollerDiameterM * ws;
    const top = ring.rollerHeightM * ws / 2;
    // Pull and load meet over the roller's centre; the net force floats above them.
    const add = (kind: SegForceKind, inwardN: number, lift: number): void => {
      const share = Math.abs(inwardN) / strongest;
      if (share < SMALLEST) return;
      const reach = Math.min(share, LONGEST) * unit * (inwardN > 0 ? -1 : 1);
      const y = top * lift;
      out.push({
        kind, ring: i, forceN: Math.abs(inwardN),
        from: [c * R, y, s * R], to: [c * (R + reach), y, s * (R + reach)],
        cut: share > LONGEST
      });
    };
    add('pull', h.pullN, 1.15);
    add('load', -h.neededN, 1.15);
    add('net', h.marginN, 2.2);
  });
  return out;
}

type Point = [number, number];

/** Clip space → canvas pixels; null behind the camera. */
function project(m: ArrayLike<number>, p: readonly number[], w: number, h: number): Point | null {
  const cw = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (cw < 1e-4) return null;
  const x = (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / cw;
  const y = (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / cw;
  return [(x * 0.5 + 0.5) * w, (0.5 - y * 0.5) * h];
}

function drawArrow(ctx: CanvasRenderingContext2D, a: SegForceArrow, p: Point, q: Point): void {
  const { color } = SEG_FORCE_STYLE[a.kind];
  const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
  const len = Math.hypot(dx, dy);
  const [ux, uy] = [dx / len, dy / len];
  const head = Math.min(11, len * 0.6);
  const strokes = (color2: string, width: number): void => {
    ctx.strokeStyle = ctx.fillStyle = color2;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    ctx.lineTo(q[0] - ux * head * 0.7, q[1] - uy * head * 0.7);
    if (a.cut) {
      // Two bars across the shaft: this arrow is shorter than its force.
      for (const t of [0.5, 0.5 + 6 / len]) {
        const [mx, my] = [p[0] + dx * t, p[1] + dy * t];
        ctx.moveTo(mx - uy * 6 - ux * 2, my + ux * 6 - uy * 2);
        ctx.lineTo(mx + uy * 6 + ux * 2, my - ux * 6 + uy * 2);
      }
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(q[0], q[1]);
    ctx.lineTo(q[0] - ux * head - uy * head * 0.5, q[1] - uy * head + ux * head * 0.5);
    ctx.lineTo(q[0] - ux * head + uy * head * 0.5, q[1] - uy * head - ux * head * 0.5);
    ctx.closePath();
    ctx.fill();
    if (width > 4) ctx.stroke();
  };
  // A dark edge keeps the arrow readable over a bright scene.
  strokes('rgba(0, 8, 16, 0.85)', 6);
  strokes(color, 2.5);
}

const LABEL_H = 15;

interface Box { x: number; y: number; w: number }

/** Beside the arrow's head, kept inside the view and clear of the labels already placed. Pure. */
export function placeLabel(p: Point, q: Point, w: number, view: Point, placed: readonly Box[]): Box {
  const x = Math.max(4, Math.min(view[0] - w - 4, q[0] + (q[0] >= p[0] ? 6 : -6 - w)));
  let y = Math.max(4, Math.min(view[1] - LABEL_H - 4, q[1] - 7));
  for (let tries = 0; tries < placed.length; tries++) {
    const hit = placed.find((b) => x < b.x + b.w && b.x < x + w && Math.abs(b.y - y) < LABEL_H + 1);
    if (!hit) break;
    y = hit.y + LABEL_H + 2;
  }
  return { x, y, w };
}

function drawLabel(ctx: CanvasRenderingContext2D, a: SegForceArrow, p: Point, q: Point, view: Point, placed: Box[]): void {
  const text = `${SEG_FORCE_STYLE[a.kind].short} ${forceText(a.forceN)}`;
  const box = placeLabel(p, q, ctx.measureText(text).width + 8, view, placed);
  placed.push(box);
  const { x, y, w } = box;
  ctx.fillStyle = 'rgba(0, 8, 16, 0.8)';
  ctx.fillRect(x, y, w, LABEL_H);
  ctx.fillStyle = SEG_FORCE_STYLE[a.kind].color;
  ctx.fillText(text, x + 4, y + 8);
}

export class SegForceOverlay {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;

  constructor(host: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'seg-force-arrows';
    this.canvas.hidden = true;
    this.canvas.setAttribute('aria-hidden', 'true'); // the panel's table says the same
    Object.assign(this.canvas.style, { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '3' });
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
  }

  hide(): void {
    if (!this.canvas.hidden) this.canvas.hidden = true;
    this.canvas.style.display = 'none';
  }

  draw(arrows: readonly SegForceArrow[], viewProj: ArrayLike<number>, origin: ArrayLike<number>): void {
    const ctx = this.ctx;
    const host = this.canvas.parentElement;
    if (!ctx || !host) return;
    this.canvas.hidden = false;
    this.canvas.style.display = 'block';
    const [w, h] = [host.clientWidth, host.clientHeight];
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const [pw, ph] = [Math.round(w * dpr), Math.round(h * dpr)];
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineCap = 'round';
    const at = (p: readonly number[]): Point | null =>
      project(viewProj, [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]], w, h);
    const drawn = arrows.flatMap((a) => {
      const [p, q] = [at(a.from), at(a.to)];
      return p && q && Math.hypot(q[0] - p[0], q[1] - p[1]) > 4 ? [{ a, p, q }] : [];
    });
    for (const { a, p, q } of drawn) drawArrow(ctx, a, p, q);
    const placed: Box[] = [];
    // A roller that is out of sight gets no label at the edge.
    for (const { a, p, q } of drawn) {
      if (p[0] >= 0 && p[0] <= w && p[1] >= 0 && p[1] <= h) drawLabel(ctx, a, p, q, [w, h], placed);
    }
  }
}
