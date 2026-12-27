/// <reference types="vite/client" />
/** The link's CSS, inlined into the lazy chunk so the entry stylesheet does not grow. */
import { h } from './dom';
import css from './panel.css?inline';

export function installMobilityStyles(): void {
  if (document.getElementById('mobility-styles')) return;
  document.head.append(h('style', { id: 'mobility-styles', textContent: css }));
}
