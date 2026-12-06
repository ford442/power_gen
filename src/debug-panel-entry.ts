/**
 * How a person opens the WebGPU performance panel: **Ctrl+Shift+D** or
 * `window.openDebugPanel()` (FPS history, frame / GPU time, resource counts,
 * GPU-timing toggle, benchmark).
 *
 * The panel (`debug-panel*.ts`, ~20 kB) is built on first use, from a lazy
 * chunk. It used to be constructed at every WebGPU boot although nothing in
 * the app opened it — it cost the entry-to-first-frame path bytes and DOM for
 * a feature nobody had asked for yet (#281). Both renderers boot without it.
 *
 * WebGL2 has its own, smaller keys (`webgl2-debug-controls`); there this is a
 * no-op that says so.
 */
import { reportAppError } from './app-error';
import type { PerformanceProfiler } from './performance-profiler';

export async function toggleDebugPanel(): Promise<void> {
  const viz = window.multiVisualizer;
  if (window.currentRenderer !== 'webgpu' || !viz?.profiler) {
    console.info('[debug-panel] the performance panel is WebGPU-only; WebGL2 has w / p / n / space / . / [ / ] keys');
    return;
  }
  if (!viz.debugPanel) {
    const { DebugPanel } = await import('./debug-panel');
    // A second press during the import must not build a second panel.
    viz.debugPanel ??= new DebugPanel(viz.profiler as unknown as PerformanceProfiler);
  }
  viz.debugPanel.toggle();
}

export function installDebugPanelEntry(): void {
  window.openDebugPanel = toggleDebugPanel;
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey && e.shiftKey && e.code === 'KeyD')) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    e.preventDefault();
    toggleDebugPanel().catch((err: unknown) => reportAppError('debug-panel', err));
  });
}
