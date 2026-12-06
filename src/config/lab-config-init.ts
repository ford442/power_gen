/**
 * Boot-time half of LabConfig: decode the page's share hash before anything
 * reads `labConfig()`.
 *
 * Its own module on purpose. `lab-config.ts` is reached by every Web Worker
 * (plant, experiment, replay, wasm-offline), and Vite bundles each worker as a
 * separate graph — so a dynamic `import('./share-url')` left inside lab-config
 * made all four workers (and the main bundle) emit their own copy of
 * `share-url` and `share-link`, though no worker ever decodes a share link
 * (#281). Only `main.ts` imports this file.
 */
import { showLabNotice } from '../lab-notice';
import {
  hasPrimedShareHash,
  isShareHash,
  labConfig,
  pageHash,
  primeShareHash,
  type LabConfig
} from './lab-config';

/**
 * Decode the page's share hash (if any) so the first `labConfig()` read
 * already includes it. Boot awaits this before choosing a renderer; without a
 * `#lab=` / `#lab2=` hash it resolves immediately and loads nothing.
 */
export async function initLabConfig(): Promise<LabConfig> {
  const hash = pageHash();
  if (isShareHash(hash) && !hasPrimedShareHash(hash)) {
    let fields: Record<string, unknown> = {};
    let broken = hash.includes('#lab2=') && !/#lab2=[zj][A-Za-z0-9_-]+/.test(hash);
    if (!broken) {
      try {
        const { decodeHashFields } = await import('./share-url');
        fields = await decodeHashFields(hash);
      } catch (err) {
        console.warn('[lab-config] could not decode the share link — ignoring it:', err);
        broken = true;
      }
    }
    // Used to be a console warning only: the page then looked like the link
    // had worked (#280 S2).
    if (broken) {
      showLabNotice(
        'This share link could not be read (it may be cut off or damaged), so the lab opened with its default settings. Ask for a fresh link.',
        'warn',
        { id: 'bad-share-link' }
      );
    }
    primeShareHash(hash, fields);
  }
  return labConfig();
}
