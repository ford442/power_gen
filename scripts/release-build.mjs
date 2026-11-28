#!/usr/bin/env node
/**
 * release-build.mjs — the one production build (#278). `npm run release:build`.
 *
 * Fails (never warns) on:
 *   1. Node major ≠ config/toolchain.json `node`, or a tool-version mirror
 *      that drifted (`check:toolchain`).
 *   2. A stale src/wasm/sim-core/sim_core.wasm: its baked
 *      `sim_core_source_hash()` ≠ the hash of today's C++ sources + emsdk pin.
 *   3. Any Vite / Rolldown warning during the build.
 *   4. `check:bundle-budget` or `check:entry-chunk` on *this* output.
 * Then moves every `.map` and `.vite/` out of the artifact into `<out>-maps/`
 * (CI uploads that as a workflow artifact) and checks none is left.
 *
 * Usage: node scripts/release-build.mjs [--base /power_gen/] [--out dist]
 *   --base  deploy path (default: VITE_BASE_PATH, else './' — works from any subpath)
 *   --out   output dir, relative to the repo (default: dist)
 * Escape hatch for local experiments only: RELEASE_ALLOW_NODE_MISMATCH=1.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { toolchain } from './toolchain.mjs';
import { simCoreSourceHash } from './sim-core-source-hash.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const base = arg('base', process.env.VITE_BASE_PATH || './');
const outDir = resolve(ROOT, arg('out', 'dist'));
const mapsDir = `${outDir}-maps`;

const fail = (msg) => { console.error(`\n[release] FAIL: ${msg}`); process.exit(1); };
const step = (msg) => console.log(`\n[release] ── ${msg}`);
const node = (script, args = [], env = {}) =>
  execFileSync(process.execPath, [join(ROOT, script), ...args], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });

// 1 ── pins ────────────────────────────────────────────────────────────────
step('toolchain pins');
const pins = toolchain(ROOT);
const nodeMajor = process.versions.node.split('.')[0];
if (nodeMajor !== String(pins.node)) {
  const msg = `node ${process.versions.node} ≠ pinned ${pins.node} (config/toolchain.json, .nvmrc). Use: nvm use`;
  if (process.env.RELEASE_ALLOW_NODE_MISMATCH === '1') console.warn(`[release] (allowed) ${msg}`);
  else fail(msg);
}
try { node('scripts/toolchain.mjs', ['--check']); } catch { fail('check:toolchain — a tool version is written outside config/toolchain.json'); }
console.log(`[release] node ${process.versions.node} (pin ${pins.node}); emsdk pin ${pins.emsdk} (WASM is prebuilt, not rebuilt here)`);

// 2 ── WASM freshness ──────────────────────────────────────────────────────
step('sim_core.wasm freshness');
{
  const { loadSimCoreFromDisk } = await import('./lib/sim-core-shim.mjs');
  const mod = await loadSimCoreFromDisk(process.env.SIM_CORE_DIR ?? join(ROOT, 'src/wasm/sim-core'));
  const want = simCoreSourceHash(ROOT);
  const got = mod.sim_core_source_hash();
  if (got !== want) {
    fail(`sim_core.wasm is stale: binary source hash ${got} ≠ sources ${want}.\n` +
      `  Rebuild with emsdk ${pins.emsdk} (npm run wasm:build) or wait for build-wasm.yml to commit it.`);
  }
  console.log(`[release] sim_core ${mod.sim_core_version()} — source hash ${got} matches`);
}

// 3 ── build ───────────────────────────────────────────────────────────────
step(`vite build → ${relative(ROOT, outDir)} (base ${base})`);
{
  const { build, createLogger } = await import('vite');
  const logger = createLogger('info');
  const warnings = [];
  const warn = logger.warn.bind(logger);
  logger.warn = (m, o) => { warnings.push(m); warn(m, o); };
  logger.warnOnce = (m, o) => { if (!warnings.includes(m)) { warnings.push(m); warn(m, o); } };
  process.env.VITE_BASE_PATH = base;
  await build({
    configFile: join(ROOT, 'vite.config.js'),
    base,
    customLogger: logger,
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: { onwarn(w) { warnings.push(`${w.code ?? 'WARN'}: ${w.message}`); warn(`[rolldown] ${w.message}`); } }
    }
  });
  if (warnings.length) fail(`${warnings.length} build warning(s) — a release build has none:\n  ${warnings.join('\n  ')}`);
}

// 4 ── budgets on this output (they read .vite/manifest.json) ─────────────
step('bundle budget + entry chunk');
try { node('scripts/check-bundle-budget.mjs', ['--dist', outDir]); } catch { fail('check:bundle-budget'); }
try { node('scripts/check-entry-chunk.mjs', ['--dist', outDir]); } catch { fail('check:entry-chunk'); }

// 5 ── strip build internals ───────────────────────────────────────────────
step(`move .map + .vite/ → ${relative(ROOT, mapsDir)}`);
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const full = join(dir, n);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}
rmSync(mapsDir, { recursive: true, force: true });
let moved = 0;
for (const f of walk(outDir)) {
  const rel = relative(outDir, f);
  if (!rel.endsWith('.map') && !rel.split(/[\\/]/).includes('.vite')) continue;
  const dest = join(mapsDir, rel);
  mkdirSync(dirname(dest), { recursive: true });
  try { renameSync(f, dest); } catch { cpSync(f, dest); rmSync(f); }
  moved++;
}
rmSync(join(outDir, '.vite'), { recursive: true, force: true });
const leftovers = walk(outDir).map((f) => relative(outDir, f)).filter((r) => r.endsWith('.map') || r.includes('.vite'));
if (leftovers.length) fail(`build internals left in the artifact: ${leftovers.join(', ')}`);
// The bundle must not point at the maps it no longer ships.
const refs = walk(outDir).filter((f) => /\.(js|css)$/.test(f)).filter((f) => /sourceMappingURL=/.test(readFileSync(f, 'utf8')));
if (refs.length) fail(`sourceMappingURL left in: ${refs.map((f) => relative(outDir, f)).join(', ')}`);

// 6 ── summary ─────────────────────────────────────────────────────────────
const files = walk(outDir);
const bytes = files.reduce((n, f) => n + statSync(f).size, 0);
const js = files.filter((f) => f.endsWith('.js'));
const jsGzip = js.reduce((n, f) => n + gzipSync(readFileSync(f)).length, 0);
const stamp = JSON.parse(readFileSync(join(outDir, 'version.json'), 'utf8'));
if (stamp.sha === 'unknown') fail('version.json has no commit SHA (no git, no BUILD_SHA / GITHUB_SHA)');
if (stamp.dirty) console.warn('[release] note: working tree is dirty — this build is not of a clean commit');
console.log(`\n[release] OK  ${stamp.sha}${stamp.dirty ? ' (dirty)' : ''}  built ${stamp.builtAt}  base ${stamp.base}`);
console.log(`[release]     ${files.length} files, ${(bytes / 1048576).toFixed(2)} MB; ${js.length} JS = ${(jsGzip / 1024).toFixed(0)} kB gzip`);
console.log(`[release]     ${moved} map / manifest files in ${relative(ROOT, mapsDir)}/ (not deployed)`);
if (!existsSync(join(outDir, 'embed-demo.html'))) fail('embed-demo.html missing (docs/EMBED.md)');
