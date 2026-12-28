/**
 * Challenge panel — pick a goal, set what it lets you set, guess, run, and see
 * whether the run met it (docs/CHALLENGES.md). Lazy chunk. A non-modal dialog
 * of native controls; Escape closes it, and what changes is spoken through the
 * focus live region. Simulated, not metrology.
 */
import './panel.css';
import { addRun } from '../analysis/run-store';
import { columnMeta } from '../analysis/run-columns';
import { reportAppError } from '../app-error';
import { labConfig, persistLabConfig } from '../config/lab-config';
import { announce } from '../focus-live-region';
import { CHALLENGES, findChallenge } from './catalog';
import { setCurrentChallenge } from './current';
import {
  buildExperiment, controlText, formatValue, judgeRun, liveConditions, startValues,
  type ChallengeControl, type ChallengeDef, type ControlValues, type Display, type Verdict
} from './define';
import { parseProgress, withCompletion } from './progress';

const PANEL_ID = 'challengePanel';

interface Panel {
  root: HTMLElement;
  show(id: string): void;
  close(): void;
}

let open: Panel | null = null;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), props);
}

function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { type: 'button', className: 'ctrl-btn', textContent: text });
  b.addEventListener('click', onClick);
  return b;
}

/** How to show a condition's value: as the challenge shows that key, else as the dashboard does. */
function displayFor(def: ChallengeDef, key: string): Display {
  if (def.predict.key === key) return def.predict;
  if (def.score?.key === key) return def.score;
  const m = columnMeta(key);
  return { scale: m.scale, unit: m.unit, digits: m.digits };
}

/** Switch the view to the challenge's bench, so the learner is looking at it. */
function showBench(mode: string): void {
  const current = window.multiVisualizer?.currentView;
  if (current !== mode) window.setMode?.(mode);
}

async function shareUrl(def: ChallengeDef): Promise<string> {
  const { encodeShareHash } = await import('../config/share-link');
  const { pageUrlWithoutHash } = await import('../config/share-url');
  const { labFieldSpec } = await import('../config/lab-config');
  const url = new URL(pageUrlWithoutHash());
  // A query parameter outranks the hash, so the ones the link sets must go.
  for (const key of ['challenge', 'mode', 'experiment', 'circuit'] as const) {
    for (const alias of labFieldSpec(key).url) url.searchParams.delete(alias);
  }
  url.hash = await encodeShareHash({ challenge: def.id, mode: def.config.mode });
  return url.toString();
}

function build(opener: HTMLElement | null): Panel {
  const root = el('section', { id: PANEL_ID, className: 'challenge-panel', tabIndex: -1 });
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'false');
  root.setAttribute('aria-labelledby', 'challengeTitle');

  const values = new Map<string, ControlValues>();
  let def: ChallengeDef = CHALLENGES[0];
  let abort: AbortController | null = null;
  let hintsShown = 0;

  // ── fixed frame ──
  const head = el('div', { className: 'challenge-head' });
  const closeBtn = button('×', () => close());
  closeBtn.setAttribute('aria-label', 'Close challenges');
  head.append(el('h2', { id: 'challengeTitle', textContent: 'Challenges' }), closeBtn);

  const select = el('select', { id: 'challengeSelect' });
  const pick = el('div', { className: 'challenge-pick' });
  pick.append(el('label', { htmlFor: 'challengeSelect', textContent: 'Challenge' }), select);
  const solvedLine = el('p', { className: 'challenge-foot' });
  const goal = el('p', { id: 'challengeGoal' });
  root.setAttribute('aria-describedby', 'challengeGoal');

  const settings = el('fieldset');
  const predict = el('fieldset');
  const guess = el('input', { id: 'challengeGuess', type: 'number', step: 'any', inputMode: 'decimal' });
  const guessLabel = el('label', { htmlFor: 'challengeGuess' });
  const guessUnit = el('span');
  const guessRow = el('div', { className: 'challenge-guess' });
  guessRow.append(guessLabel, guess, guessUnit);
  predict.append(el('legend', { textContent: 'Predict first' }), guessRow);

  const liveBtn = button('Run on the bench', () => { void run('live').catch(reportRun); });
  const quickBtn = button('Quick run', () => { void run('offline').catch(reportRun); });
  quickBtn.title = 'The same run, stepped faster than real time without animating the bench';
  const cancelBtn = button('Cancel', () => abort?.abort());
  cancelBtn.hidden = true;
  const actions = el('div', { className: 'challenge-actions' });
  actions.append(liveBtn, quickBtn, cancelBtn);

  const status = el('p', { className: 'challenge-status' });
  const conditions = el('ul', { className: 'challenge-conditions' });
  const result = el('section', { className: 'challenge-result', hidden: true });
  const hintBtn = button('', () => showHint());
  const hintList = el('ol', { id: 'challengeHints' });
  const share = el('div', { className: 'challenge-share' });
  const linkBox = el('input', { type: 'text', readOnly: true, hidden: true });
  linkBox.setAttribute('aria-label', 'Challenge link');
  share.append(button('Copy challenge link', () => { void copyLink().catch(reportRun); }), linkBox);

  root.append(
    head, pick, goal, settings, predict, actions, status,
    el('h3', { textContent: 'To pass' }), conditions, result,
    el('h3', { textContent: 'Hints' }), hintList, hintBtn, share, solvedLine,
    el('p', { className: 'challenge-foot', textContent: 'Progress stays in this browser. Simulated, not metrology.' })
  );

  function reportRun(err: unknown): void {
    reportAppError('challenges', err);
  }

  function say(text: string): void {
    status.textContent = text;
    announce(text);
  }

  function renderList(): void {
    const done = parseProgress(labConfig().challengesDone);
    select.replaceChildren(...CHALLENGES.map((c) => {
      const best = done.get(c.id);
      const mark = done.has(c.id) ? '✓ ' : '';
      const bestText = best !== null && best !== undefined && c.score ? ` — best ${formatValue(best, c.score)}` : '';
      return el('option', { value: c.id, textContent: `${mark}${c.title}${bestText}` });
    }));
    select.value = def.id;
    solvedLine.textContent = `Solved ${CHALLENGES.filter((c) => done.has(c.id)).length} of ${CHALLENGES.length}.`;
  }

  function controlRow(c: ChallengeControl, current: ControlValues): HTMLElement {
    const id = `challengeControl-${c.id}`;
    const row = el('div', { className: 'challenge-control' });
    const label = el('label', { htmlFor: id, textContent: c.label });
    if (c.choices) {
      const input = el('select', { id });
      input.append(...c.choices.map((x) => el('option', { value: String(x.value), textContent: x.label })));
      input.value = String(current[c.id]);
      input.addEventListener('change', () => { current[c.id] = Number(input.value); });
      row.append(label, el('span'), input);
      return row;
    }
    const input = el('input', { id, type: 'range', min: String(c.min), max: String(c.max), step: String(c.step), value: String(current[c.id]) });
    const out = el('output');
    out.htmlFor.add(id);
    const sync = (): void => {
      current[c.id] = Number(input.value);
      out.textContent = controlText(c, current[c.id]);
      input.setAttribute('aria-valuetext', out.textContent);
    };
    input.addEventListener('input', sync);
    sync();
    row.append(label, out, input);
    return row;
  }

  function renderConditions(states: ReturnType<typeof liveConditions>): void {
    conditions.replaceChildren(...states.map((c, i) => {
      const p = def.pass[i];
      const key = p.stat?.key ?? p.ratio!.num;
      const value = p.stat ? c.measured[p.stat.of] : c.measured.ratio;
      const state = c.pending ? 'waiting' : c.pass ? 'met' : 'unmet';
      const li = el('li');
      li.dataset.state = state;
      const shown = c.pending ? 'waiting for the run' : `${formatValue(value, displayFor(def, key))} — ${state === 'met' ? 'met' : 'not met'}`;
      li.textContent = `${c.label}: ${shown}`;
      return li;
    }));
  }

  function showHint(): void {
    if (hintsShown >= def.hints.length) return;
    const text = def.hints[hintsShown++];
    hintList.append(el('li', { textContent: text }));
    announce(`Hint ${hintsShown}: ${text}`);
    renderHintButton();
  }

  function renderHintButton(): void {
    hintBtn.textContent = `Show a hint (${hintsShown} of ${def.hints.length} shown)`;
    hintBtn.disabled = hintsShown >= def.hints.length;
  }

  function show(id: string): void {
    abort?.abort();
    def = findChallenge(id) ?? CHALLENGES[0];
    setCurrentChallenge(def.id);
    let current = values.get(def.id);
    if (!current) values.set(def.id, (current = startValues(def)));
    goal.textContent = def.goal;
    settings.replaceChildren(el('legend', { textContent: 'Your settings' }), ...def.controls.map((c) => controlRow(c, current)));
    guessLabel.textContent = def.predict.prompt;
    guessUnit.textContent = def.predict.unit ?? '';
    guess.value = '';
    status.textContent = '';
    result.hidden = true;
    linkBox.hidden = true;
    hintsShown = 0;
    hintList.replaceChildren();
    renderHintButton();
    renderConditions(liveConditions(def, { columns: ['t', ...def.record], rows: [] }));
    renderList();
    showBench(def.config.mode);
  }

  function setBusy(busy: boolean): void {
    settings.disabled = busy;
    predict.disabled = busy;
    liveBtn.disabled = quickBtn.disabled = busy;
    cancelBtn.hidden = !busy;
  }

  function renderResult(verdict: Verdict, guessed: number, runId: string): void {
    const p = def.predict;
    const title = el('h3', { textContent: verdict.passed ? 'Solved!' : 'Not yet', tabIndex: -1 });
    const lines = el('ul');
    lines.append(el('li', { textContent: `You guessed ${formatValue(guessed, p)}; the run gave ${formatValue(verdict.measured, p)}.` }));
    if (verdict.score !== null && def.score) {
      const best = parseProgress(labConfig().challengesDone).get(def.id);
      const bestText = best !== null && best !== undefined ? ` Best so far: ${formatValue(best, def.score)}.` : '';
      lines.append(el('li', { textContent: `${def.score.label}: ${formatValue(verdict.score, def.score)}.${bestText}` }));
    }
    for (const c of verdict.conditions) if (!c.pass) lines.append(el('li', { textContent: `Missed: ${c.label}.` }));
    result.dataset.passed = String(verdict.passed);
    result.replaceChildren(title, lines, button('Open in analysis', () => {
      window.openAnalysis?.([runId]).catch(reportRun);
    }));
    result.hidden = false;
    title.focus();
  }

  async function run(runner: 'live' | 'offline'): Promise<void> {
    if (abort) return;
    const target = def;
    const scale = target.predict.scale ?? 1;
    const guessed = guess.value.trim() === '' ? Number.NaN : Number(guess.value);
    if (!Number.isFinite(guessed)) {
      say('Enter your guess first.');
      guess.focus();
      return;
    }
    const controller = (abort = new AbortController());
    setBusy(true);
    result.hidden = true;
    say(runner === 'live' ? 'Running on the bench.' : 'Running.');
    cancelBtn.focus();
    renderConditions(liveConditions(target, { columns: ['t', ...target.record], rows: [] }));
    try {
      const { runExperimentDetailed } = await import('../experiments/run');
      const outcome = await runExperimentDetailed(buildExperiment(target, values.get(target.id)!), {
        runner,
        store: false,
        signal: controller.signal,
        onSample: (table) => { if (def === target) renderConditions(liveConditions(target, table)); },
        onProgress: (f) => { if (def === target) status.textContent = `Running… ${Math.round(f * 100)}%`; }
      });
      if (def !== target || controller.signal.aborted) return;
      const verdict = judgeRun(target, outcome.run);
      const record = addRun({
        ...outcome.run,
        prediction: { key: target.predict.key, of: target.predict.of, guess: guessed / scale, measured: verdict.measured }
      });
      renderConditions(liveConditions(target, record));
      if (verdict.passed) complete(target, verdict, guessed / scale);
      renderResult(verdict, guessed / scale, record.id);
      const warned = outcome.warnings.length ? ` Note: ${outcome.warnings.join(' ')}` : '';
      say(`${verdict.passed ? 'Solved.' : 'Not solved yet.'} You guessed ${formatValue(guessed / scale, target.predict)}, the run gave ${formatValue(verdict.measured, target.predict)}.${warned}`);
    } catch (err) {
      if (def === target) say(controller.signal.aborted ? 'Run cancelled.' : `Could not run: ${err instanceof Error ? err.message : String(err)}`);
      if (!controller.signal.aborted) console.warn('[challenges]', err);
    } finally {
      if (abort === controller) abort = null;
      setBusy(false);
    }
  }

  /** Remember it, and tell a teacher console or the embedding page. */
  function complete(target: ChallengeDef, verdict: Verdict, guessed: number): void {
    persistLabConfig('challengesDone', withCompletion(labConfig().challengesDone, target, verdict.score));
    renderList();
    void import('../embed/classroom')
      .then((m) => m.reportChallenge({
        type: 'lab:challenge',
        challenge: target.id,
        completed: true,
        title: target.title,
        ...(verdict.score !== null ? { score: verdict.score } : {}),
        guess: guessed,
        ...(Number.isFinite(verdict.measured) ? { measured: verdict.measured } : {})
      }))
      .catch(reportRun);
  }

  async function copyLink(): Promise<void> {
    const url = await shareUrl(def);
    linkBox.value = url;
    linkBox.hidden = false;
    try {
      await navigator.clipboard.writeText(url);
      say('Challenge link copied.');
    } catch {
      linkBox.select();
      say('Copy the selected link.');
    }
  }

  function close(): void {
    abort?.abort();
    setCurrentChallenge(null);
    root.remove();
    open = null;
    opener?.focus?.();
  }

  select.addEventListener('change', () => show(select.value));
  root.addEventListener('keydown', (e) => {
    // Keep the lab's single-key shortcuts (Space, ., [ ], digits) out of the panel.
    e.stopPropagation();
    if (e.key === 'Escape') close();
  });

  return { root, show, close };
}

/** Open the panel, on `id` when given (an unknown id shows the first challenge). */
export function openChallenges(id?: string | null): HTMLElement {
  if (!open) {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open = build(opener);
    document.body.appendChild(open.root);
    open.show(id ?? CHALLENGES[0].id);
  } else if (id) {
    open.show(id);
  }
  open.root.focus();
  return open.root;
}

export function closeChallenges(): void {
  open?.close();
}
