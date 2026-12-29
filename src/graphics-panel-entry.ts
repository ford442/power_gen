/**
 * The "Graphics settings" button (Rendering section),
 * `window.openGraphicsSettings()` and `window.runBenchmark()`. The panel and
 * the benchmark are lazy chunks.
 */
import { withLoadingNotice } from './lab-notice';

export function installGraphicsPanelEntry(): void {
  const open = async (): Promise<void> => (await import('./graphics-panel')).openGraphicsPanel();
  window.openGraphicsSettings = open;
  window.runBenchmark = async (options) => (await import('./benchmark/runner')).runBenchmark(options);
  document.getElementById('graphicsSettingsBtn')?.addEventListener('click', () => {
    void withLoadingNotice('the graphics settings', open);
  });
}
