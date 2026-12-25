/**
 * The "Graphics settings" button (Rendering section) and
 * `window.openGraphicsSettings()`. The panel itself is a lazy chunk.
 */
import { withLoadingNotice } from './lab-notice';

export function installGraphicsPanelEntry(): void {
  const open = async (): Promise<void> => (await import('./graphics-panel')).openGraphicsPanel();
  window.openGraphicsSettings = open;
  document.getElementById('graphicsSettingsBtn')?.addEventListener('click', () => {
    void withLoadingNotice('the graphics settings', open);
  });
}
