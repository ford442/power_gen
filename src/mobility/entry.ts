/**
 * Home ↔ scooter link (ADR-0023): the only part of it in the entry chunk. The
 * switch, the hooks and the remembered preference live here; the bus, its
 * controls and the energy panel are a lazy chunk (./install) that a visitor who
 * never links the benches does not download.
 */
import { reportAppError } from '../app-error';
import { labConfig, persistLabConfig } from '../config/lab-config';
import { withLoadingNotice } from '../lab-notice';

let wanted = false;
let chunk: Promise<typeof import('./install')> | null = null;

function load(): Promise<typeof import('./install')> {
  // A failed fetch (offline, stale deploy) is retried on the next try.
  chunk ??= import('./install').catch((err: unknown) => {
    chunk = null;
    throw err;
  });
  return chunk;
}

function paint(): void {
  document.body.classList.toggle('home-mobility', wanted);
  const toggle = document.getElementById('homeMobilityToggle') as HTMLInputElement | null;
  if (toggle) toggle.checked = wanted;
}

/** Link or unlink the two benches. Independent of the energy, field and charge buses. */
export async function setHomeMobility(enabled: boolean, opts: { remember?: boolean } = {}): Promise<void> {
  wanted = !!enabled;
  // Before the first await: a lab mode puts the stored preference back right after calling this.
  if (opts.remember !== false) persistLabConfig('homeMobility', wanted);
  paint();
  if (!wanted) {
    window.multiVisualizer?.session?.mobility?.setCouplingEnabled(false);
    return;
  }
  const install = await withLoadingNotice('the home and scooter link', load);
  if (!install) {
    // The notice has said why; do not show a switch that is on over benches that are not linked.
    wanted = false;
    paint();
    return;
  }
  const session = window.multiVisualizer?.session;
  // The switch may have been turned off again while the chunk loaded.
  if (session) install.installMobility(session).setCouplingEnabled(wanted);
}

async function openHomeMobility(): Promise<void> {
  await setHomeMobility(true);
  if (wanted) (await load()).openMobilityPanel();
}

export function wireHomeMobility(): void {
  window.setHomeMobility = setHomeMobility;
  window.openHomeMobility = openHomeMobility;
  document.getElementById('homeMobilityToggle')?.addEventListener('change', (e) => {
    setHomeMobility((e.target as HTMLInputElement).checked).catch((err: unknown) => reportAppError('home-mobility', err));
  });
  if (labConfig().homeMobility) {
    setHomeMobility(true, { remember: false }).catch((err: unknown) => reportAppError('home-mobility', err));
  }
}
