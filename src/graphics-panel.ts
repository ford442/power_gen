/**
 * Graphics settings panel (lazy chunk; graphics-panel-entry.ts opens it).
 *
 * Every control is a LabConfig field, so the URL flags and this panel are the
 * same settings: a choice is remembered in localStorage and drops the matching
 * URL flag, which would otherwise win again on the next load. Quality, render
 * scale and anti-aliasing apply at once; HDR, P3 and the GPU preference are
 * fixed when the device and canvas are created and need a reload.
 */
import {
  labConfig, labConfigSource, persistLabConfig, setLabUrlParam, type LabConfig, type LabConfigKey
} from './config/lab-config';
import { onFrame } from './frame-clock';
import { withLoadingNotice } from './lab-notice';

const PANEL_ID = 'graphics-panel';
const RELOAD_KEYS = ['hdr', 'p3', 'gpuPower'] as const;
/** The module loads on first open, before any control can change these. */
const atBoot = RELOAD_KEYS.map((k) => labConfig()[k]);

export type AaChoice = 'taa' | 'msaa' | 'none';

export function aaChoice(c: Pick<LabConfig, 'taa' | 'fxaa'>): AaChoice {
  return c.taa ? 'taa' : c.fxaa ? 'msaa' : 'none';
}

/** Remember one setting (`null` = back to the default) and let it beat the URL flag it replaces. */
export function saveGraphicsSetting<K extends LabConfigKey>(key: K, value: LabConfig[K] | null): void {
  persistLabConfig(key, value);
  if (labConfigSource(key) === 'url') setLabUrlParam(key, null);
  // Storage blocked: the URL still carries it across the reload.
  if (value !== null && labConfig()[key] !== value) setLabUrlParam(key, value);
}

function applyLive(): void {
  window.multiVisualizer?.applyGraphicsSettings?.();
}

function displayHas(query: string): boolean {
  return typeof matchMedia === 'function' && matchMedia(query).matches;
}

function row(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const el = document.createElement('label');
  el.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 12px;margin:8px 0;';
  el.append(Object.assign(document.createElement('span'), { textContent: label }), control);
  if (hint) {
    const note = Object.assign(document.createElement('small'), { textContent: hint });
    note.style.cssText = 'flex-basis:100%;opacity:0.75;';
    el.append(note);
  }
  return el;
}

function select(id: string, options: Array<[value: string, text: string]>, value: string, onChange: (v: string) => void): HTMLSelectElement {
  const el = Object.assign(document.createElement('select'), { id });
  el.style.cssText = 'background:#081018;color:#cfe;border:1px solid #2a3b52;border-radius:4px;padding:4px;';
  // A value from the URL that is not a listed step still has to show.
  const all = options.some(([v]) => v === value) ? options : [...options, [value, value] as [string, string]];
  for (const [v, text] of all) el.append(Object.assign(document.createElement('option'), { value: v, textContent: text }));
  el.value = value;
  el.addEventListener('change', () => onChange(el.value));
  return el;
}

function checkbox(id: string, checked: boolean, enabled: boolean, onChange: (on: boolean) => void): HTMLInputElement {
  const el = Object.assign(document.createElement('input'), { type: 'checkbox', id, checked, disabled: !enabled });
  el.addEventListener('change', () => onChange(el.checked));
  return el;
}

function statusText(): string {
  const q = window.getRendererInfo?.()?.quality;
  if (!q) return '';
  const hz = q.displayRefreshMs > 0 ? ` · display about ${Math.round(1000 / q.displayRefreshMs)} Hz` : '';
  return `Now: ${q.tier} · ${Math.round(q.renderScale * 100)}% resolution${hz}`;
}

export function openGraphicsPanel(): void {
  const open = document.getElementById(PANEL_ID) as HTMLDialogElement | null;
  if (open) {
    open.close();
    return;
  }
  const opener = document.activeElement as HTMLElement | null;
  const config = labConfig();
  const webgpu = window.currentRenderer === 'webgpu';

  const dialog = Object.assign(document.createElement('dialog'), { id: PANEL_ID });
  dialog.setAttribute('aria-label', 'Graphics settings');
  // Not modal: the scene stays visible and live behind it.
  dialog.style.cssText = 'position:fixed;inset:56px 12px auto auto;margin:0;z-index:1000;width:min(92vw,340px);max-height:calc(100vh - 80px);overflow:auto;background:#0d1420;color:#d8e6f5;border:1px solid #2a3b52;border-radius:8px;padding:14px;font:13px system-ui,sans-serif;';

  const title = Object.assign(document.createElement('h2'), { textContent: 'Graphics' });
  title.style.cssText = 'margin:0 0 8px;font-size:15px;';
  const status = Object.assign(document.createElement('p'), { id: 'gfx-status' });
  status.style.cssText = 'margin:8px 0;font-size:12px;opacity:0.8;min-height:1.2em;';
  const reload = Object.assign(document.createElement('button'), {
    type: 'button', className: 'ctrl-btn', id: 'gfx-reload', textContent: 'Reload to apply', onclick: () => location.reload()
  });
  const syncReload = (): void => {
    const now = labConfig();
    reload.hidden = RELOAD_KEYS.every((k, i) => now[k] === atBoot[i]);
  };
  const saveForReload = <K extends typeof RELOAD_KEYS[number]>(key: K, value: LabConfig[K] | null): void => {
    saveGraphicsSetting(key, value);
    syncReload();
  };

  dialog.append(title);
  if (webgpu) {
    const hdr = displayHas('(dynamic-range: high)') && config.color === 'linear';
    const p3 = displayHas('(color-gamut: p3)');
    dialog.append(
      row('Quality', select('gfx-quality', [['auto', 'Auto'], ['low', 'Low'], ['high', 'High'], ['ultra', 'Ultra']],
        config.quality, (v) => { saveGraphicsSetting('quality', v === 'auto' ? null : v as LabConfig['quality']); applyLive(); }),
      'Auto lowers the resolution, then effects, only when the GPU cannot keep up.'),
      row('Render scale', select('gfx-scale', [['auto', 'Automatic'], ['1', '100%'], ['0.85', '85%'], ['0.7', '70%'], ['0.5', '50%']],
        labConfigSource('renderScale') === 'default' ? 'auto' : String(config.renderScale),
        (v) => { saveGraphicsSetting('renderScale', v === 'auto' ? null : Number(v)); applyLive(); })),
      row('Anti-aliasing', select('gfx-aa', [['taa', 'Temporal'], ['msaa', 'MSAA / FXAA'], ['none', 'Minimal (no TAA or FXAA)']],
        aaChoice(config), (v) => {
          saveGraphicsSetting('taa', v === 'taa' ? null : false);
          saveGraphicsSetting('fxaa', v === 'none' ? false : null);
          applyLive();
        })),
      row('HDR output', checkbox('gfx-hdr', config.hdr, hdr || config.hdr, (on) => saveForReload('hdr', on || null)),
        hdr ? undefined : 'This display does not report HDR.'),
      row('Wide colour (P3)', checkbox('gfx-p3', config.p3, p3 || config.p3, (on) => saveForReload('p3', on || null)),
        p3 ? undefined : 'This display does not report the P3 gamut.')
    );
  } else {
    const note = Object.assign(document.createElement('p'), {
      textContent: 'Quality, render scale, anti-aliasing and colour options need the WebGPU renderer.'
    });
    dialog.append(note);
  }
  dialog.append(row('GPU preference', select('gfx-power', [['high-performance', 'Performance'], ['low-power', 'Battery saving']],
    config.gpuPower, (v) => saveForReload('gpuPower', v === 'low-power' ? v : null)),
  'A hint for machines with two GPUs; the browser may ignore it.'));

  const scope = select('gfx-bench-scope', [['all', 'All benches'], ['quick', 'Overview + this bench']], 'all', () => {});
  scope.setAttribute('aria-label', 'Benchmark scope');
  const bench = Object.assign(document.createElement('button'), {
    type: 'button', className: 'ctrl-btn', id: 'gfx-benchmark', textContent: 'Run benchmark',
    onclick: () => {
      const quick = scope.value === 'quick';
      dialog.close();
      void withLoadingNotice('the benchmark', async () => {
        await (await import('./benchmark/panel')).openBenchmarkPanel(quick);
      });
    }
  });
  const benchRow = document.createElement('div');
  benchRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:space-between;margin:12px 0 8px;padding-top:10px;border-top:1px solid #2a3b52;';
  benchRow.append(scope, bench);
  dialog.append(benchRow);

  const buttons = document.createElement('div');
  buttons.style.cssText = 'display:flex;gap:6px;justify-content:flex-end;margin-top:8px;';
  buttons.append(reload, Object.assign(document.createElement('button'), {
    type: 'button', className: 'ctrl-btn', textContent: 'Close', onclick: () => dialog.close()
  }));
  dialog.append(status, buttons);
  syncReload();

  const offFrame = onFrame(() => { status.textContent = statusText(); }, { hz: 2 });
  dialog.addEventListener('keydown', (e) => {
    // Keep the lab's single-key shortcuts out of the selects.
    e.stopPropagation();
    if (e.key === 'Escape') dialog.close();
  });
  dialog.addEventListener('close', () => {
    offFrame();
    dialog.remove();
    opener?.focus?.();
  });
  document.body.append(dialog);
  dialog.show();
  status.textContent = statusText();
}
