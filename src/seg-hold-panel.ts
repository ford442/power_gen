/**
 * Magnetic hold panel (ADR-0024): what holds each ring's rollers to their
 * stator ring, what the speed asks for, and when they would let go. Under the
 * SEG layout buttons, in both renderers, with the polarity switch, the force
 * arrows (seg-force-arrows.ts) and a banner over the view past the release
 * speed.
 *
 * Loaded with the ring panel on the first SEG focus. It only reads the plant
 * (`segOperator.physics`, whichever thread or language steps it) and writes
 * setpoints; every number is physics/seg-hold.ts, which the tests check.
 */
import { SEG_HOLD } from '../generated/physics-constants';
import { setLabUrlParam } from './config/lab-config';
import { onFrame } from './frame-clock';
import { segDriveFor, segPowers, segReleaseOmega, segRingHolds, type SegPowers, type SegRingHold } from './physics/seg-hold';
import { segFieldGain, segPolaritySign, type SegPlantState } from './physics/seg-roller-plant';
import { SEG_FORCE_STYLE, SegForceOverlay, forceText, segForceArrows, type SegForceKind } from './seg-force-arrows';
import { displaySegPhase, type SegPhaseSource } from './seg-kinematics';
import { ringName } from './seg-ring-materials';
import type { SegLayout } from './devices/types';

/** The slice of either visualizer this reads. */
export interface HoldVis extends SegPhaseSource {
  currentView?: string;
  segLayout?: SegLayout | null;
  session?: { segForces: boolean } | null;
  devices?: Record<string, { position?: ArrayLike<number>; config?: { position?: ArrayLike<number> } } | undefined>;
  cameraController?: { getViewProjMatrix?: () => Float32Array } | null;
}

/** "Set drive just below release" aims for this share of the release speed. */
const BELOW_RELEASE = 0.9;

const rpmText = (rpm: number): string => (rpm >= 10 || rpm === 0 ? rpm.toFixed(0) : rpm.toFixed(1));
const list = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const badge = (kind: 'sim' | 'assumed'): string => `<span class="seg-src-badge ${kind}">${kind.toUpperCase()}</span>`;

const watts = (w: number): string => {
  const a = Math.abs(w);
  const text = a >= 1e6 ? `${(a / 1e6).toPrecision(3)} MW` : a >= 1000 ? `${(a / 1000).toPrecision(3)} kW` : `${a.toFixed(a < 10 ? 1 : 0)} W`;
  return `${w < 0 && !/^0(\.0)? /.test(text) ? '−' : ''}${text}`;
};

export interface HoldReading {
  level: 'held' | 'slipping' | 'released';
  /** Short, for the banner over the view. */
  title: string;
  /** Why, with this moment's numbers. */
  text: string;
}

/** What the panel says about a state. Pure. */
export function holdReading(holds: readonly SegRingHold[], names: readonly string[]): HoldReading {
  const lower = names.map((n) => n.toLowerCase());
  const off = holds.flatMap((h, i) => (h.status === 'released' ? [i] : []));
  if (off.length) {
    // The ring furthest beyond its hold explains it best.
    const worst = off.reduce((a, b) => (holds[b].marginN < holds[a].marginN ? b : a));
    const h = holds[worst];
    const why = h.marginN < 0
      ? `At ${rpmText(h.rpm)} rpm a roller of the ${lower[worst]} needs ${forceText(h.neededN)} toward the axis to stay on its circle, and its magnets pull with ${forceText(h.pullN)}.`
      : `The magnets are pulling the ${lower[worst]} back in.`;
    return {
      level: 'released',
      title: `Exceeds magnetic hold: ${off.length === holds.length && off.length > 1 ? 'every ring' : list(off.map((i) => lower[i]))}`,
      text: `${why} Only the assumed cage keeps the rollers in.`
    };
  }
  const slipping = holds.flatMap((h, i) => (h.status === 'slipping' ? [i] : []));
  if (slipping.length) {
    return {
      level: 'slipping',
      title: `Rollers slipping: ${list(slipping.map((i) => lower[i]))}`,
      text: 'The magnets press the rollers on, but friction has not yet turned them as fast as they orbit.'
    };
  }
  const first = holds.reduce((best, h, i) => (h.releaseOmega < holds[best].releaseOmega ? i : best), 0);
  return {
    level: 'held',
    title: 'Held by the magnets',
    text: `The pull is more than every ring needs. The ${lower[first]} lets go first, at ${rpmText(holds[first].releaseRpm)} rpm.`
  };
}

const STATUS_TEXT: Record<SegRingHold['status'], string> = { held: 'held', slipping: 'slipping', released: 'let go' };

/** The per-ring table. Pure. */
export function holdTableHtml(holds: readonly SegRingHold[], names: readonly string[]): string {
  const kn = (n: number): string => forceText(n).replace(' kN', '');
  const rows = holds.map((h, i) => `<tr class="${h.status}"><th scope="row">${names[i].replace(' ring', '')}<b>${STATUS_TEXT[h.status]}</b></th>
      <td>${kn(h.pullN)}</td><td>${kn(h.neededN)}</td><td>${kn(h.marginN)}</td>
      <td title="Now ${rpmText(h.rpm)} rpm">${h.releaseRpm > 0 ? rpmText(h.releaseRpm) : 'never holds'}</td></tr>`).join('');
  return `<table><caption>Force on one roller, kN. Release: the ring's own rpm at which it lets go.</caption><thead><tr><th scope="col">Ring</th><th scope="col">Pull</th><th scope="col">Needed</th><th scope="col">Margin</th><th scope="col">Release</th></tr></thead><tbody>${rows}</tbody></table>`;
}

/** Drive input = change of kinetic energy + electrical output + losses. Pure. */
export function powerHtml(p: SegPowers): string {
  const row = (name: string, w: number): string => `<dt>${name}</dt><dd>${watts(w)}</dd>`;
  return `<dl>${row('Drive in', p.driveW)}${row(p.storedW < 0 ? '= from slowing down' : '= into speed', p.storedW)}${row('+ to the pickup load', p.electricalW)}${
    row('+ eddy and air drag', p.dragW)}${row('+ rolling and bearings', p.rollingW)}${row('+ rollers slipping', p.slipW)}</dl>
    <p>The Conversion Efficiency gauge is a drawn curve and not part of this balance.</p>`;
}

/** The model's assumptions, from the constants it runs on. Pure. */
export function assumptionsHtml(layout: SegLayout): string {
  const br = layout.preset === 'roschin' ? '1 T' : '1.48 T';
  const gap = layout.rings[0].gapM * 1000;
  return `<ul>
    <li>Every magnet layer is magnetised evenly along the vertical axis at ${br}, in vacuum; no iron, no demagnetisation. Its size is the assumed layer table's.</li>
    <li>Each roller is the other way up from its own ring. "Alternating" also turns every second ring over; no source documents either.</li>
    <li>The pull on a roller is from all stator rings. The other rollers are left out.</li>
    <li>Attraction cannot hold a gap: a spacer track fills the ${gap.toFixed(0)} mm and carries the pull. This is not levitation.</li>
    <li>Attraction does not drive the orbit either: around an even ring the force along the orbit is zero.</li>
    <li>A cage stops the rollers ${(gap * SEG_HOLD.cageClearanceGaps).toFixed(1)} mm further out, and a thrust face carries their weight.</li>
    <li>Friction ${SEG_HOLD.gripMu}, rolling resistance ${SEG_HOLD.rollingC}, bearing friction ${SEG_HOLD.bearingMu}. Cage friction is not modelled.</li></ul>`;
}

const STYLE = `
#seg-hold { margin-top: 10px; font-size: 0.7rem; line-height: 1.4; color: #9cf; }
#seg-hold h4 { margin: 0 0 4px; color: #dff; font-size: 0.75rem; }
#seg-hold .hold-line { margin: 4px 0; padding: 5px 7px; border-left: 3px solid #5dffa0; background: #5dffa010; }
#seg-hold .hold-line b { display: block; color: #dff; }
#seg-hold .hold-line.slipping { border-color: #ffd24a; background: #ffd24a14; }
#seg-hold .hold-line.released { border-color: #ff7a4a; background: #ff7a4a1c; }
#seg-hold td, #seg-hold thead th:not(:first-child) { padding-left: 3px; }
#seg-hold caption { text-align: left; color: #6a8a9a; }
#seg-hold tbody th b { display: block; font-weight: 400; color: #5dffa0; }
#seg-hold tr.slipping th b { color: #ffd24a; } #seg-hold tr.released th b { color: #ff9a6a; }
#seg-hold fieldset { border: 0; padding: 0; margin: 6px 0; display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
#seg-hold legend { float: left; padding: 0 6px 0 0; }
#seg-hold .layout-btn { width: auto; margin: 0; }
#seg-hold label { display: block; margin: 6px 0; cursor: pointer; }
#seg-hold .key { display: flex; gap: 10px; flex-wrap: wrap; margin: 0 0 6px; }
#seg-hold .key i { width: 14px; height: 3px; border-radius: 0; vertical-align: middle; }
#seg-hold-banner { position: absolute; top: 38px; left: 50%; transform: translateX(-50%); z-index: 5; pointer-events: none;
  max-width: min(46%, 420px); padding: 5px 10px; border: 1px solid #ff7a4a; border-radius: 4px;
  background: rgba(24, 8, 2, 0.88); color: #ffd9c8; font-size: 0.72rem; line-height: 1.35; text-align: center; }
#seg-hold-banner[hidden] { display: none; }`;

const KEY = (Object.keys(SEG_FORCE_STYLE) as SegForceKind[])
  .map((k) => `<span><i style="background:${SEG_FORCE_STYLE[k].color}"></i>${SEG_FORCE_STYLE[k].label}</span>`).join('');

const MARKUP = `<h4>Magnetic hold ${badge('sim')}</h4>
  <div class="hold-line" data-line><b data-title role="status"></b><span data-why></span></div>
  <div data-table></div>
  <fieldset><legend>Ring poles ${badge('assumed')}</legend>
    <button type="button" class="layout-btn" data-poles="alternating">Alternating</button>
    <button type="button" class="layout-btn" data-poles="same">All alike</button></fieldset>
  <button type="button" class="layout-btn" data-below style="margin:6px 0"></button>
  <label><input type="checkbox" data-arrows> Force arrows on one roller per ring</label>
  <div class="key" data-key>${KEY}</div>
  <details><summary>Where the drive power goes ${badge('sim')}</summary><div data-power></div></details>
  <details><summary>What the model assumes ${badge('assumed')}</summary><div data-assumed></div></details>`;

class SegHoldPanel {
  private readonly root = document.createElement('div');
  private readonly banner = document.createElement('div');
  private readonly arrows: SegForceOverlay;
  private readonly painted = new Map<Element, string>();
  private listed: SegLayout | null = null;

  constructor(private readonly vis: () => HoldVis | undefined) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);
    this.root.id = 'seg-hold';
    this.root.className = 'seg-rings';
    this.root.innerHTML = MARKUP;
    document.getElementById('seg-layout-info')?.after(this.root);
    const view = document.getElementById('canvas-wrapper') ?? document.body;
    this.banner.id = 'seg-hold-banner';
    this.banner.hidden = true;
    this.banner.setAttribute('aria-hidden', 'true'); // the panel's status line says it
    view.appendChild(this.banner);
    this.arrows = new SegForceOverlay(view);
    this.wire();
    onFrame(() => this.paintArrows());
    onFrame(() => this.paint(), { hz: 4 });
  }

  private el<T extends HTMLElement>(key: string): T {
    return this.root.querySelector<T>(`[data-${key}]`)!;
  }

  /** The plant as the switches stand now, also while it is paused. */
  private state(): SegPlantState | null {
    const op = window.segOperator;
    return op ? { ...op.physics, segPolarity: op.segPolarity } : null;
  }

  private wire(): void {
    this.root.querySelectorAll<HTMLElement>('[data-poles]').forEach((btn) => btn.addEventListener('click', () => {
      const poles = btn.dataset.poles === 'same' ? 'same' : 'alternating';
      window.segOperator.segPolarity = segPolaritySign(poles);
      setLabUrlParam('segPolarity', poles);
      this.paint();
    }));
    this.el('below').addEventListener('click', () => {
      const s = this.state();
      const v = document.getElementById('driveVal');
      if (!s) return;
      const drive = this.driveBelowRelease(s);
      window.segOperator.targetDrive = drive;
      const slider = document.getElementById('driveControl') as HTMLInputElement | null;
      if (slider) slider.value = String(Math.round(drive * 100));
      if (v) v.textContent = `${(drive * 100).toFixed(1)}%`;
    });
    this.el<HTMLInputElement>('arrows').addEventListener('change', (e) => {
      const on = (e.target as HTMLInputElement).checked;
      const session = this.vis()?.session;
      if (session) session.segForces = on;
      setLabUrlParam('segForces', on);
      this.paint();
    });
  }

  private driveBelowRelease(s: SegPlantState): number {
    return segFieldGain(s.magneticFieldStrength) > 0
      ? Math.min(1, segDriveFor(BELOW_RELEASE * segReleaseOmega(s), s.magneticFieldStrength)) : 0;
  }

  /** Write only what changed. */
  private put(el: HTMLElement, html: string): void {
    if (this.painted.get(el) === html) return;
    this.painted.set(el, html);
    el.innerHTML = html;
  }

  paint(): void {
    const v = this.vis();
    const s = this.state();
    const layout = v?.segLayout;
    const seen = v?.currentView === 'seg' && !!s && !!layout;
    if (!seen) {
      this.banner.hidden = true;
      return;
    }
    const names = layout.rings.map((_r, i) => ringName(layout, i));
    const holds = segRingHolds(s);
    const reading = holdReading(holds, names);
    this.el('line').className = `hold-line ${reading.level}`;
    // Announced when it changes; the reason has numbers that move all the time.
    this.put(this.el('title'), reading.title);
    this.put(this.el('why'), reading.text);
    this.put(this.el('table'), holdTableHtml(holds, names));
    this.put(this.el('power'), powerHtml(segPowers(s, window.segOperator.getDrive())));
    this.banner.hidden = reading.level !== 'released';
    this.put(this.banner, `${reading.title}. Only the assumed cage keeps the rollers in.`);

    const poles = s.segPolarity < 0 ? 'same' : 'alternating';
    this.root.querySelectorAll<HTMLElement>('[data-poles]').forEach((btn) => {
      const on = btn.dataset.poles === poles;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    const arrowsOn = !!v.session?.segForces;
    this.el<HTMLInputElement>('arrows').checked = arrowsOn;
    this.el('key').hidden = !arrowsOn;
    this.el('key').style.display = arrowsOn ? '' : 'none';
    const below = this.el<HTMLButtonElement>('below');
    const drive = this.driveBelowRelease(s);
    below.disabled = drive <= 0;
    this.put(below, `Set the drive just below release (${(drive * 100).toFixed(1)} %)`);
    if (layout !== this.listed) {
      this.listed = layout;
      this.put(this.el('assumed'), assumptionsHtml(layout));
    }
  }

  private paintArrows(): void {
    const v = this.vis();
    const s = v?.session?.segForces && v.currentView === 'seg' ? this.state() : null;
    const viewProj = s ? v?.cameraController?.getViewProjMatrix?.() : null;
    if (!v?.segLayout || !s || !viewProj) return this.arrows.hide();
    const seg = v.devices?.seg;
    this.arrows.draw(segForceArrows(s, v.segLayout, displaySegPhase(v)), viewProj, seg?.position ?? seg?.config?.position ?? [0, 0, 0]);
  }
}

let panel: SegHoldPanel | null = null;

/** Build the panel once; later calls repaint it (a layout change, SEG in focus again). */
export function showSegHoldPanel(vis: () => HoldVis | undefined): void {
  panel ??= new SegHoldPanel(vis);
  panel.paint();
}
