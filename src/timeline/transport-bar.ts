/**
 * The transport bar under the 3-D view, both renderers: play / pause, step,
 * slow motion, and the rewind scrubber with branch / back / compare.
 */
import './transport-bar.css';
import { onFrame } from '../frame-clock';
import { withLoadingNotice } from '../lab-notice';
import type { LabSession } from '../session/lab-session';
import { RATE_STOPS } from '../session/session-clock';
import { segOperator } from '../seg-operator-state';
import { telemetryHub } from '../telemetry-hub';
import type { Timeline } from './timeline';
import { transportKey } from './transport-keys';

/** Below this view width the bar no longer fits between the label and the gauge. */
const COMPACT_BELOW_PX = 760;

type Props = Record<string, string | number | boolean>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) node.setAttribute(key, String(value));
  node.append(...children);
  return node;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** The SEG operator sliders do not follow state on their own: show what a rewind restored. */
function syncOperatorSliders(): void {
  const sliders: [string, string, number, string][] = [
    ['driveControl', 'driveVal', Math.round(segOperator.targetDrive * 100), '%'],
    ['fieldControl', 'fieldVal', Math.round(segOperator.magneticFieldStrength * 100), ''],
    ['loadControl', 'loadVal', Math.round(segOperator.loadResistance), '']
  ];
  for (const [inputId, labelId, value, unit] of sliders) {
    const input = document.getElementById(inputId) as HTMLInputElement | null;
    const label = document.getElementById(labelId);
    // No `input` event: that would write the rounded value back over the state.
    if (input) input.value = String(value);
    if (label) label.textContent = `${value}${unit}`;
  }
}

export function mountTransportBar(
  session: LabSession,
  timeline: Timeline,
  host: HTMLElement = document.getElementById('canvas-wrapper') ?? document.body
): () => void {
  const clock = session.clock;
  const button = (id: string, label: string, title: string, keys?: string): HTMLButtonElement => el('button', {
    type: 'button', id, class: 'ctrl-btn', title, 'aria-label': label,
    ...(keys ? { 'aria-keyshortcuts': keys } : {})
  });

  const play = button('transportPlay', 'Pause simulation', 'Play / pause (Space)', 'Space');
  const step = button('transportStep', 'Step one frame', 'Step one frame (.)', '.');
  step.textContent = '⇥ Step';
  const rate = el('select', { id: 'transportRate', 'aria-label': 'Slow motion', title: 'Slow motion ([ slower, ] faster)' },
    ...[...RATE_STOPS].reverse().map((r) => el('option', { value: r }, `${r}×`)));
  const time = el('span', { id: 'transportTime', title: 'Lab clock (simulated seconds)' });

  const scrub = el('input', {
    type: 'range', id: 'transportScrub', min: 0, max: 0, step: 0.1, value: 0,
    'aria-label': 'Rewind (seconds before the latest recorded moment)'
  });
  const offset = el('span', { id: 'transportOffset' });
  const resume = button('transportResume', 'Resume from here', 'Run on from this moment; the later run is kept as a ghost trace');
  resume.textContent = 'Resume from here';
  const latest = button('transportLatest', 'Back to latest', 'Return to the newest moment, dropping changes made while rewound');
  latest.textContent = 'Back to latest';
  const compare = button('transportCompare', 'Compare with the previous run', 'Open both traces in the analysis panel');
  compare.textContent = 'Compare';
  const note = el('div', { id: 'transportNote', role: 'status' });

  const bar = el('div', { id: 'transport-bar', role: 'group', 'aria-label': 'Simulation transport' },
    el('div', { class: 'transport-row' }, play, step, rate, scrub, offset, time),
    el('div', { class: 'transport-row transport-rewound' }, resume, latest, compare),
    note);

  let dragging = false;

  const paint = (): void => {
    const status = timeline.status();
    const rewound = status.at !== null;
    setText(play, clock.paused ? '▶ Play' : '⏸ Pause');
    play.setAttribute('aria-label', rewound ? 'Resume from here' : clock.paused ? 'Resume simulation' : 'Pause simulation');
    if (document.activeElement !== rate) rate.value = String(clock.rate);
    setText(time, `t ${telemetryHub.getSimTimeS().toFixed(1)} s`);

    const span = status.end - status.start;
    const behind = rewound ? status.end - status.at! : 0;
    if (!dragging) {
      scrub.min = String(-span);
      scrub.value = String(-behind);
    }
    scrub.disabled = !!status.blocked || span <= 0;
    const where = rewound ? `−${behind.toFixed(1)} s` : 'live';
    setText(offset, where);
    scrub.setAttribute('aria-valuetext', rewound ? `${behind.toFixed(1)} seconds ago` : 'live');

    resume.hidden = latest.hidden = !rewound;
    compare.hidden = !status.compare;
    setText(note, status.blocked ?? status.notice);
    note.hidden = !note.textContent;
    bar.classList.toggle('rewound', rewound);
  };

  const act = (run: () => void): void => {
    run();
    paint();
  };
  const toggle = (): void => act(() => {
    if (timeline.status().at !== null) timeline.resume();
    else clock.toggle();
  });
  const stepOnce = (): void => act(() => {
    if (timeline.status().at !== null) {
      timeline.stepForward();
      syncOperatorSliders();
    } else {
      clock.step();
    }
  });

  play.addEventListener('click', toggle);
  step.addEventListener('click', stepOnce);
  rate.addEventListener('change', () => act(() => clock.setRate(Number(rate.value))));
  scrub.addEventListener('pointerdown', () => { dragging = true; });
  for (const type of ['pointerup', 'pointercancel', 'blur']) {
    scrub.addEventListener(type, () => act(() => { dragging = false; }));
  }
  scrub.addEventListener('input', () => act(() => {
    // The right-hand end is "now": there is nothing to rewind to there.
    const back = -Number(scrub.value);
    if (back <= 0) timeline.backToLatest();
    else timeline.seek(timeline.status().end - back);
    syncOperatorSliders();
  }));
  resume.addEventListener('click', () => act(() => timeline.resume()));
  latest.addEventListener('click', () => act(() => {
    timeline.backToLatest();
    syncOperatorSliders();
  }));
  compare.addEventListener('click', () => {
    const runs = timeline.status().compare;
    // The notice reports a failed chunk load itself.
    if (runs) void withLoadingNotice('the analysis panel', async () => window.openAnalysis?.(runs));
  });

  const onKey = (event: KeyboardEvent): void => {
    const action = transportKey(event);
    if (!action) return;
    event.preventDefault();
    if (action === 'toggle') toggle();
    else if (action === 'step') stepOnce();
    else act(() => clock.nudgeRate(action === 'slower' ? -1 : 1));
  };
  document.addEventListener('keydown', onKey);

  host.append(bar);
  document.body.classList.add('has-transport');
  // The side panels decide how wide the view is, so the layout follows the view
  // rather than the window.
  const layout = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    bar.classList.toggle('compact', host.clientWidth < COMPACT_BELOW_PX);
    const top = bar.getBoundingClientRect().top;
    if (top > 0) document.body.style.setProperty('--transport-clearance', `${Math.round(window.innerHeight - top + 6)}px`);
  });
  layout?.observe(host);
  layout?.observe(bar);
  paint();
  const offFrame = onFrame(paint, { hz: 8 });
  const offClock = clock.subscribe(paint);
  const offTimeline = timeline.subscribe(paint);

  return () => {
    offFrame();
    offClock();
    offTimeline();
    document.removeEventListener('keydown', onKey);
    layout?.disconnect();
    document.body.classList.remove('has-transport');
    bar.remove();
  };
}
