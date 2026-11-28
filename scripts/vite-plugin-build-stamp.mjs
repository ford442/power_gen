/**
 * vite-plugin-build-stamp.mjs — says which commit a build is (#278).
 *
 * Writes `dist/version.json` ({ sha, shortSha, dirty, ref, builtAt, base })
 * and puts `<meta name="build-sha">` / `<meta name="build-time">` into
 * index.html. The app reads the meta tags (src/build-info.ts →
 * `getRendererInfo().build`), so no JS chunk carries the stamp: chunk hashes
 * stay a function of the sources, and two builds of one commit are identical
 * apart from index.html and version.json.
 *
 * `version.json` is kept out of the service-worker precache
 * (vite-plugin-precache.mjs SKIP) — a cached copy would report an old SHA.
 *
 * Inputs, first match wins:
 *   sha      BUILD_SHA, GITHUB_SHA, `git rev-parse HEAD`, else "unknown"
 *   builtAt  SOURCE_DATE_EPOCH (seconds), else now
 *   ref      BUILD_REF, GITHUB_REF_NAME, `git rev-parse --abbrev-ref HEAD`
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const VERSION_FILE = 'version.json';

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/** The stamp for the checkout at `cwd`. Pure apart from env / git. */
export function resolveBuildStamp(cwd = process.cwd(), env = process.env, now = new Date()) {
  const sha = env.BUILD_SHA || env.GITHUB_SHA || git(['rev-parse', 'HEAD'], cwd) || 'unknown';
  // Only meaningful for a local checkout; CI builds a clean clone.
  const dirty = !env.BUILD_SHA && !env.GITHUB_SHA && git(['status', '--porcelain', '--untracked-files=no'], cwd) !== '';
  const ref = env.BUILD_REF || env.GITHUB_REF_NAME || git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd) || null;
  const epoch = Number(env.SOURCE_DATE_EPOCH);
  const builtAt = (Number.isFinite(epoch) && epoch > 0 ? new Date(epoch * 1000) : now).toISOString();
  return { sha, shortSha: sha.slice(0, 7), dirty, ref, builtAt };
}

const escapeAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** @returns {import('vite').Plugin} */
export default function buildStampPlugin() {
  let stamp = null;
  let outDir = '';
  let base = './';
  return {
    name: 'seg-build-stamp',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      base = config.base;
      stamp = resolveBuildStamp(resolve(config.root, '..'));
    },
    transformIndexHtml() {
      return [
        { tag: 'meta', attrs: { name: 'build-sha', content: escapeAttr(stamp.sha + (stamp.dirty ? '-dirty' : '')) }, injectTo: 'head' },
        { tag: 'meta', attrs: { name: 'build-time', content: escapeAttr(stamp.builtAt) }, injectTo: 'head' }
      ];
    },
    writeBundle: {
      sequential: true,
      // Before the precache plugin's walk (also 'post'; plugin order decides).
      order: 'post',
      handler() {
        writeFileSync(join(outDir, VERSION_FILE), `${JSON.stringify({ ...stamp, base }, null, 2)}\n`);
      }
    }
  };
}
