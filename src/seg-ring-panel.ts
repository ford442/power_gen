/**
 * SEG ring details: a hover card over the 3-D view and the same data as a list
 * under the layout buttons (for touch and keyboard), in both renderers.
 *
 * Loaded on the first SEG focus (bench-window-api.ts), so boot does not pay for
 * it or for the citations. Every line says whether a source gives the value
 * (SPEC), we assumed it (ASSUMED), or this model computed it (SIM); see
 * `Provenance` in seg-ring-materials.ts, which owns the numbers.
 */
import { invertMat4, rayFromScreen } from './assets/gltf/gltf-pick';
import { onFrame } from './frame-clock';
import { showSegHoldPanel, type HoldVis } from './seg-hold-panel';
import { computeRollerPositionsXZ } from './seg-layout';
import { displaySegPhase, type SegPhaseSource } from './seg-kinematics';
import { pickSegRing, ringMaterials, ringName, ringSpeed, type Provenance, type RingHit, type RingPart } from './seg-ring-materials';
import { ROSCHIN_RING, SEG_LAYERS } from '../generated/seg-layers';
import {
  ROSCHIN_RING_SOURCE, SEG_LAYER_ORDER_ALTERNATIVE, SEG_LAYER_ORDER_SOURCE, SEG_LAYER_SOURCES
} from '../generated/seg-layer-sources';
import type { SegLayout, SegLayoutRing } from './devices/types';

/** The slice of either visualizer this reads. */
interface VisLike extends SegPhaseSource {
  currentView?: string;
  segLayout?: SegLayout | null;
  devices?: Record<string, { position?: ArrayLike<number>; config?: { position?: ArrayLike<number> } } | undefined>;
  canvas?: HTMLCanvasElement;
  cameraController?: { getViewProjMatrix?: () => Float32Array; camera?: { position?: number[] } } | null;
  camera?: { camera?: { position?: number[] } } | null;
}

const LABEL: Record<Provenance, string> = { spec: 'SPEC', assumed: 'ASSUMED', sim: 'SIM', claim: 'CLAIM' };
const badge = (p: Provenance): string => `<span class="seg-src-badge ${p}">${LABEL[p]}</span>`;
const mm = (m: number, digits = 0): string => (m * 1000).toFixed(digits);
/** A band's edges; the 0.8 mm foil needs the decimal, the layers do not. */
const bandMm = (a: number, b: number): string => {
  const digits = b - a < 0.002 ? 1 : 0;
  return `${mm(a, digits)}–${mm(b, digits)}`;
};
const kg = (m: number): string => (m >= 100 ? m.toFixed(0) : m >= 1 ? m.toFixed(1) : m.toPrecision(2));

const PART: Record<RingPart, string> = { stator: 'stator', rollers: 'rollers' };

/** Layer table of one part. `active` marks the band under the pointer. */
function layerTable(layout: SegLayout, ring: SegLayoutRing, part: RingPart, active = -1): string {
  const m = ringMaterials(layout, ring, part);
  const rows = m.layers.map((l) => `<tr${l.layer === active ? ' class="on"' : ''}>
      <th scope="row"><i style="background:rgb(${SEG_LAYERS[l.layer].capColor.showroom.map((c) => Math.round(c * 255)).join(',')})"></i>${l.name}<small>${l.material}${l.remanenceT ? `, B<sub>r</sub> ${l.remanenceT} T` : ''}</small></th>
      <td>${bandMm(l.innerM, l.outerM)}</td><td>${(l.volumeM3 * 1000).toPrecision(3)}</td><td>${kg(l.massKg)}</td></tr>`).join('');
  return `<table><thead><tr><th scope="col">${part === 'stator' ? 'Stator, inside → outside' : `${ring.fullCount} rollers, inside → outside`}</th><th scope="col">r, mm</th><th scope="col">litres</th><th scope="col">kg</th></tr></thead>
    <tbody>${rows}</tbody><tfoot><tr><th scope="row">Total ${badge('sim')}</th><td></td><td>${(m.volumeM3 * 1000).toPrecision(3)}</td><td>${kg(m.massKg)}</td></tr></tfoot></table>`;
}

/** Orbit speed now, on the operator gauge's scale. */
function speedText(layout: SegLayout, ring: SegLayoutRing): string {
  const op = globalThis.window?.segOperator;
  const s = ringSpeed(layout, ring, (op?.rotationSpeed ?? 0) * 30, op?.physics.segOmega ?? 0);
  return s.rpm >= 1
    ? `${s.rpm.toFixed(0)} rpm · ${s.metresPerSecond.toFixed(1)} m/s (drawn ${s.drawnSlowdown.toFixed(0)}× slower)`
    : 'at rest — press Spin-up';
}

function facts(layout: SegLayout, ring: SegLayoutRing): string {
  const searl = layout.preset === 'searl';
  const roschin = layout.preset === 'roschin';
  return `<dl>
    <dt>Rollers</dt><dd>${ring.fullCount}${ring.count < ring.fullCount ? ` (${ring.count} drawn)` : ''} ${badge(searl ? 'spec' : 'assumed')}</dd>
    <dt>Gap</dt><dd>${mm(ring.gapM)} mm ${badge(roschin ? 'spec' : 'assumed')}</dd>
    <dt>Stator</dt><dd>r ${mm(ring.statorInnerM)}–${mm(ring.statorOuterM)} mm, h ${mm(ring.statorHeightM)} mm ${badge('sim')}</dd>
    <dt>Roller</dt><dd>⌀ ${mm(ring.rollerDiameterM)} mm ${badge('sim')}</dd>
    <dt>Orbit speed</dt><dd><span data-ring-speed="${ring.index}">${speedText(layout, ring)}</span> ${badge('sim')}</dd></dl>`;
}

const FOOTNOTE = 'Sizes are derived from the roller counts, the gap and an assumed outer orbit. They are not measurements of a prototype.';

function constructionNote(layout: SegLayout): string {
  return layout.laminated
    ? `Layer order ${badge('spec')} layer widths and unnamed materials ${badge('assumed')}`
    : `1 T magnet in 0.8 mm copper foil, no layers ${badge('spec')} which faces the foil covers ${badge('assumed')}`;
}

const POLES = `Red is a north pole, blue a south pole: every magnet is assumed to be magnetised vertically, each roller opposite to its ring (or all alike, if you switch the polarity) ${badge('assumed')}. No source gives a pattern to reproduce.`;

/** The hover card's content for a hit. Exported for the tests. */
export function ringCardHtml(layout: SegLayout, hit: Pick<RingHit, 'ringIndex' | 'part' | 'layer'>): string {
  const ring = layout.rings[hit.ringIndex];
  return `<strong>${ringName(layout, hit.ringIndex)} — ${PART[hit.part]}</strong>
    ${facts(layout, ring)}${layerTable(layout, ring, hit.part, hit.layer)}
    <p>${constructionNote(layout)}</p>
    <p>${FOOTNOTE} ${POLES}</p>`;
}

/** The full list under the layout buttons. Exported for the tests. */
export function ringListHtml(layout: SegLayout): string {
  const rings = layout.rings.map((ring, i) => `<details><summary>${ringName(layout, i)} — ${ring.fullCount} rollers, stator ${kg(ringMaterials(layout, ring, 'stator').massKg)} kg</summary>
    ${facts(layout, ring)}${layerTable(layout, ring, 'stator')}${layerTable(layout, ring, 'rollers')}</details>`).join('');
  const used = layout.laminated ? SEG_LAYERS : SEG_LAYERS.slice(2);
  const properties = used.map((l) => {
    const src = SEG_LAYER_SOURCES[l.id];
    return `<li><b>${l.name}</b> (${l.material}): <span title="${src.densityKgM3}">${l.densityKgM3} kg/m³</span> ·
      <span title="${src.muR}">μ<sub>r</sub> ${l.muR}</span> · <span title="${src.conductivitySm}">σ ${l.conductivitySm.toExponential(2)} S/m</span>
      <small>${[src.densityKgM3, src.muR, src.conductivitySm, src.remanenceT].filter(Boolean).join('; ')}</small></li>`;
  }).join('');
  return `<p>${constructionNote(layout)}</p>${rings}
    <details><summary>Material data and sources</summary><ul>${properties}</ul>
      <p>Layer order: ${SEG_LAYER_ORDER_SOURCE}. Another source disagrees: ${SEG_LAYER_ORDER_ALTERNATIVE}. One-ring build: ${ROSCHIN_RING_SOURCE}.</p></details>
    ${layout.preset === 'roschin' ? `<p>The paper puts ${ROSCHIN_RING.statorMagnetMassKg} kg of magnet in the stator ${badge('spec')} but gives no cross-section, so the ring derived here does not weigh the same.</p>` : ''}
    <p>${FOOTNOTE} ${POLES} Field lines come from the magnet layers of the rings and the rollers.</p>
    <p>Self-running, output above input, cooling and weight loss ${badge('claim')}: reported, never independently verified, and not simulated.</p>`;
}

const STYLE = `
#seg-ring-card { position: absolute; z-index: 40; width: 290px; pointer-events: none; padding: 8px 10px;
  background: rgba(2, 10, 18, 0.94); border: 1px solid #0ff3; border-radius: 5px; }
#seg-ring-card, #seg-ring-list { font-size: 0.7rem; line-height: 1.4; color: #9cf; }
#seg-ring-card[hidden] { display: none; }
#seg-ring-list td small, #seg-ring-list th small { display: none; }
.seg-rings strong { color: #dff; }
.seg-rings dl { display: grid; grid-template-columns: auto 1fr; gap: 1px 8px; margin: 4px 0; }
.seg-rings dt { color: #6a8a9a; } .seg-rings dd { margin: 0; }
.seg-rings table { width: 100%; border-collapse: collapse; margin: 4px 0; }
.seg-rings th { text-align: left; font-weight: 400; } .seg-rings thead th { color: #6a8a9a; }
.seg-rings td, .seg-rings thead th:not(:first-child) { text-align: right; padding-left: 5px; white-space: nowrap; }
.seg-rings tfoot { border-top: 1px solid #0ff3; }
.seg-rings tr.on { background: #0ff2; color: #fff; }
.seg-rings i { display: inline-block; width: 9px; height: 9px; margin-right: 5px; border-radius: 2px; }
.seg-rings small { display: block; color: #6a8a9a; font-size: inherit; }
.seg-rings p { margin: 4px 0; } .seg-rings summary { cursor: pointer; color: #dff; }
.seg-rings ul { margin: 4px 0; padding-left: 14px; } .seg-rings li { margin-bottom: 4px; }`;

class SegRingPanel {
  private card: HTMLElement | null = null;
  private list: HTMLElement | null = null;
  private listed: SegLayout | null = null;
  private pointer: [number, number] | null = null;
  private shown = '';

  constructor(private readonly vis: () => VisLike | undefined) {}

  start(): void {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);
    this.card = document.createElement('div');
    this.card.id = 'seg-ring-card';
    this.card.className = 'seg-rings';
    this.card.hidden = true;
    (document.getElementById('canvas-wrapper') ?? document.body).appendChild(this.card);
    this.list = document.createElement('div');
    this.list.id = 'seg-ring-list';
    this.list.className = 'seg-rings';
    document.getElementById('seg-layout-info')?.after(this.list);

    const canvas = this.vis()?.canvas;
    canvas?.addEventListener('pointermove', (e) => {
      // A pressed button is a camera drag; a finger has the list instead.
      this.pointer = e.buttons === 0 && e.pointerType !== 'touch' ? [e.clientX, e.clientY] : null;
    });
    canvas?.addEventListener('pointerdown', () => { this.pointer = null; });
    canvas?.addEventListener('pointerleave', () => { this.pointer = null; });
    // The rollers pass under a pointer that stays still, so the card is polled.
    onFrame(() => this.tick(), { hz: 10 });
    onFrame(() => this.paintSpeeds(), { hz: 1 });
  }

  /** Redraw the list for the layout in use now, if it changed. */
  refreshList(): void {
    const layout = this.vis()?.segLayout;
    if (!this.list || !layout || layout === this.listed) return;
    this.listed = layout;
    this.list.innerHTML = ringListHtml(layout);
  }

  /** The list's speeds follow the plant; nothing else in it does. */
  private paintSpeeds(): void {
    if (this.vis()?.currentView !== 'seg' || !this.listed) return;
    const layout = this.listed;
    this.list?.querySelectorAll<HTMLElement>('[data-ring-speed]').forEach((el) => {
      const text = speedText(layout, layout.rings[Number(el.dataset.ringSpeed)]);
      if (el.textContent !== text) el.textContent = text;
    });
  }

  private hit(v: VisLike, layout: SegLayout, [x, y]: [number, number]): RingHit | null {
    const viewProj = v.cameraController?.getViewProjMatrix?.();
    const cam = v.camera?.camera?.position ?? v.cameraController?.camera?.position;
    const inv = viewProj ? invertMat4(viewProj) : null;
    if (!v.canvas || !inv || !cam) return null;
    const seg = v.devices?.seg;
    const at = seg?.position ?? seg?.config?.position ?? [0, 0, 0];
    const ray = rayFromScreen(v.canvas, x, y, inv, cam);
    const origin = ray.origin.map((c, i) => c - at[i]);
    return pickSegRing(layout, computeRollerPositionsXZ(displaySegPhase(v), layout), origin, ray.direction);
  }

  private tick(): void {
    const v = this.vis();
    const layout = v?.segLayout;
    const hit = this.pointer && layout && v?.currentView === 'seg' ? this.hit(v, layout, this.pointer) : null;
    const card = this.card!;
    card.hidden = !hit;
    if (!hit || !this.pointer) return;
    const html = ringCardHtml(layout!, hit);
    if (html !== this.shown) card.innerHTML = this.shown = html;
    const box = (card.offsetParent ?? document.body).getBoundingClientRect();
    const left = this.pointer[0] - box.left + 16;
    const top = this.pointer[1] - box.top + 12;
    const flip = left + card.offsetWidth > box.width;
    card.style.left = `${Math.max(4, flip ? left - card.offsetWidth - 32 : left)}px`;
    card.style.top = `${Math.max(4, Math.min(top, box.height - card.offsetHeight - 4))}px`;
  }
}

let panel: SegRingPanel | null = null;

/** Build the panels once; later calls redraw them (a layout change). */
export function showSegRingPanel(): void {
  const vis = (): (VisLike & HoldVis) | undefined => window.multiVisualizer as unknown as (VisLike & HoldVis) | undefined;
  if (!panel) {
    panel = new SegRingPanel(vis);
    panel.start();
  }
  panel.refreshList();
  showSegHoldPanel(vis);
}
