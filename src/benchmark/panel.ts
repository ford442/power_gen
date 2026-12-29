/**
 * The benchmark dialog: progress with Cancel, then the table, the recommended
 * tier and the JSON file. Modal, so a stray key or drag cannot disturb the
 * measured scene.
 */
import { setLabUrlParam, type LabConfig } from '../config/lab-config';
import { saveGraphicsSetting } from '../graphics-panel';
import { downloadJson } from '../telemetry/telemetry-schema';
import { topPasses, type BenchmarkReport, type BenchmarkResult } from './benchmark-report.js';
import { runBenchmark, type BenchmarkOptions } from './runner';

const PANEL_ID = 'benchmark-panel';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, style = ''): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  if (style) node.style.cssText = style;
  return node;
}

const button = (id: string, textContent: string, onclick: () => void): HTMLButtonElement =>
  el('button', { type: 'button', className: 'ctrl-btn', id, textContent, onclick });

const ms = (x: number | null): string => (x === null ? '–' : x.toFixed(1));

function costliest(r: BenchmarkResult): string {
  const [top] = Object.entries(r.passes).sort((a, b) => b[1] - a[1]);
  return top ? `${top[0]} ${ms(top[1])}` : '–';
}

function resultTable({ results, run }: BenchmarkReport): HTMLElement {
  const table = el('table', { id: 'benchmark-table' }, 'width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums;');
  const heads = ['View', 'Tier', 'Median ms', '1% low ms', 'Resolution', ...(run.gpuTiming ? ['GPU ms', 'Costliest pass'] : [])];
  const cell = (tag: 'th' | 'td', text: string, i: number): HTMLElement =>
    el(tag, { textContent: text }, `padding:3px 6px;text-align:${i < 2 ? 'left' : 'right'};white-space:nowrap;`);
  const head = table.createTHead().insertRow();
  heads.forEach((h, i) => {
    const th = cell('th', h, i);
    th.setAttribute('scope', 'col');
    head.append(th);
  });
  const body = table.createTBody();
  for (const r of results) {
    const row = [r.view, r.tier, ms(r.medianMs), ms(r.p99Ms), `${r.width}×${r.height}`, ...(run.gpuTiming ? [ms(r.gpuMs), costliest(r)] : [])];
    body.insertRow().append(...row.map((text, i) => cell('td', text, i)));
  }
  const scroll = el('div', { tabIndex: 0 }, 'overflow:auto;max-height:45vh;margin:8px 0;');
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', 'Benchmark results');
  scroll.append(table);
  return scroll;
}

function passSummary({ results, run }: BenchmarkReport): HTMLElement[] {
  if (!run.gpuTiming) return [];
  return [...new Set(results.map((r) => r.tier))].flatMap((tier) => {
    const top = topPasses(results, tier);
    return top.length
      ? [el('p', { textContent: `Costliest passes at ${tier}: ${top.map((p) => `${p.pass} ${p.ms} ms`).join(', ')}` }, 'margin:4px 0;font-size:12px;opacity:0.85;')]
      : [];
  });
}

function showReport(dialog: HTMLDialogElement, content: HTMLElement, report: BenchmarkReport): void {
  const { tier, reason } = report.recommended;
  const line = el('p', { id: 'benchmark-recommended' }, 'margin:8px 0;');
  line.append(el('strong', { textContent: `Recommended tier: ${tier ?? 'none'}. ` }), reason);
  const buttons = el('div', {}, 'display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;margin-top:8px;');
  if (tier) {
    const use = button('benchmark-use', `Use this tier (${tier})`, () => {
      saveGraphicsSetting('quality', tier as LabConfig['quality']);
      window.multiVisualizer?.applyGraphicsSettings?.();
      use.disabled = true;
      use.textContent = `Using ${tier}`;
    });
    buttons.append(use);
  }
  buttons.append(
    button('benchmark-download', 'Download JSON', () => {
      downloadJson(`seg-benchmark-${report.when.replace(/[:.]/g, '-').slice(0, 19)}.json`, report);
    }),
    button('benchmark-close', 'Close', () => dialog.close())
  );
  content.replaceChildren(line, resultTable(report), ...passSummary(report));
  if (report.renderer === 'webgpu' && !report.run.gpuTiming) {
    const note = el('p', { textContent: 'No GPU times: they need a reload with GPU timing on, and a browser that offers it. ' }, 'margin:4px 0;font-size:12px;opacity:0.85;');
    note.append(button('benchmark-timing', 'Reload with GPU timing', () => {
      setLabUrlParam('gpuTiming', true);
      location.reload();
    }));
    content.append(note);
  }
  content.append(buttons);
}

/** Run now, in a dialog. `quick`: the overview and the bench in view (SEG from the overview). */
export async function openBenchmarkPanel(quick = false, options: BenchmarkOptions = {}): Promise<void> {
  if (document.getElementById(PANEL_ID)) return;
  const opener = document.activeElement as HTMLElement | null;
  const abort = new AbortController();
  const dialog = el('dialog', { id: PANEL_ID },
    'position:fixed;inset:auto 12px 12px auto;margin:0;width:min(94vw,560px);max-height:calc(100vh - 24px);overflow:auto;background:#0d1420;color:#d8e6f5;border:1px solid #2a3b52;border-radius:8px;padding:14px;font:13px system-ui,sans-serif;');
  dialog.setAttribute('aria-label', 'Benchmark');
  const content = el('div');
  const status = el('p', { id: 'benchmark-status', textContent: 'Starting…' }, 'margin:8px 0;');
  const bar = el('progress', { max: 1, value: 0 }, 'width:100%;');
  bar.setAttribute('aria-label', 'Benchmark progress');
  content.append(
    el('p', { textContent: 'Measuring each view. Keep this page visible and leave it alone; your lab comes back as it was.' }, 'margin:0;'),
    status, bar, button('benchmark-cancel', 'Cancel', () => dialog.close())
  );
  dialog.append(
    // The default backdrop would be composited over every measured frame.
    el('style', { textContent: `#${PANEL_ID}::backdrop{display:none}` }),
    el('h2', { textContent: 'Benchmark' }, 'margin:0 0 8px;font-size:15px;'),
    content
  );
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // not the lab's shortcuts
  dialog.addEventListener('close', () => {
    abort.abort(new DOMException('Benchmark cancelled', 'AbortError'));
    dialog.remove();
    opener?.focus?.();
  });
  document.body.append(dialog);
  dialog.showModal();

  const startMs = performance.now();
  const focus = window.multiVisualizer?.session?.plantFocus() ?? 'seg';
  try {
    const report = await runBenchmark({
      ...(quick ? { views: ['overview', focus] } : {}),
      ...options,
      signal: abort.signal,
      onProgress: ({ done, total, tier, view }) => {
        bar.max = total;
        bar.value = done;
        const left = done ? Math.ceil(((performance.now() - startMs) / done) * (total - done) / 1000) : 0;
        status.textContent = `${done + 1 > total ? total : done + 1} of ${total}: ${view}${tier === 'default' ? '' : `, ${tier}`}${left ? `, about ${left} s left` : ''}`;
      }
    });
    showReport(dialog, content, report);
  } catch (err) {
    if (abort.signal.aborted) return;
    console.warn('[benchmark]', err);
    content.replaceChildren(
      el('p', { id: 'benchmark-error', textContent: err instanceof Error ? err.message : String(err) }, 'margin:8px 0;'),
      button('benchmark-close', 'Close', () => dialog.close())
    );
  }
}
