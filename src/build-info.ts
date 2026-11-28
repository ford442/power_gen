/**
 * Which commit this page was built from (#278). Read from the meta tags that
 * scripts/vite-plugin-build-stamp.mjs writes into index.html; `null` fields in
 * dev, where there is no build. Exposed as `window.getRendererInfo().build`
 * on both renderers; the same values are in `<base>/version.json`.
 */
export interface BuildInfo {
  sha: string | null;
  builtAt: string | null;
  dev: boolean;
}

function meta(name: string): string | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content || null;
}

export function buildInfo(): BuildInfo {
  return { sha: meta('build-sha'), builtAt: meta('build-time'), dev: import.meta.env.DEV };
}
