#!/usr/bin/env node
/**
 * smoke.mjs — `npm run test:smoke -- --url <deployed URL> --sha <expected>` (#279).
 *
 * The release smoke: production-mode Playwright against any deployed URL, no
 * local server (playwright.smoke.config.js, e2e/smoke/). Exit 0 only when every
 * flow passed with no console / page / network / GPU event outside the
 * allowlist (e2e/smoke/allowlist.json) AND the live version.json carries the
 * expected commit.
 *
 *   --url <url>        deployed app, e.g. https://ford442.github.io/power_gen/preview/ (required)
 *   --sha <commit>     the commit that must be live: full SHA, or ≥ 7 hex digits (required)
 *   --project <name>   webgl2 | webgpu — only that project (default: both)
 *   --out <dir>        results (default smoke-results/); emptied first
 *   --real-gpu         the webgpu project on the machine's GPU, not SwiftShader
 *                      (records the adapter; the owner's pass, docs/RELEASE.md)
 *   --inject <fault>   self-test: exception | missing-asset | server-error —
 *                      the smoke must go red; transient-5xx must stay green but list it (docs/RELEASE.md → Proving it fails)
 *   --wait <seconds>   poll version.json up to this long for the SHA to appear
 *                      (a deploy that is still propagating); default 0
 *   everything after `--` goes to Playwright (-g "share link", --headed, …)
 *
 * Then `npm run release:report -- --dir <out>` writes the State of the App.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const dd = argv.indexOf('--');
const own = dd >= 0 ? argv.slice(0, dd) : argv;
const pass = dd >= 0 ? argv.slice(dd + 1) : [];

const opt = (name) => { const i = own.indexOf(`--${name}`); return i >= 0 ? own[i + 1] : undefined; };
const flag = (name) => own.includes(`--${name}`);
const die = (msg) => { console.error(`[smoke] ${msg}`); process.exit(2); };

/** @returns {{ url?: string, sha?: string, error?: string }} */
export function parseArgs(args) {
  const get = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = get('url');
  const sha = get('sha');
  if (!url) return { error: '--url <deployed URL> is required' };
  if (!/^https?:\/\//.test(url)) return { error: `--url must be http(s): ${url}` };
  if (!sha) return { error: '--sha <expected commit> is required (the smoke proves WHICH build it tested)' };
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return { error: `--sha must be 7–40 hex digits: ${sha}` };
  return { url: url.endsWith('/') ? url : `${url}/`, sha: sha.toLowerCase() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url, sha, error } = parseArgs(own);
  if (error) die(error);
  const out = resolve(opt('out') ?? 'smoke-results');
  const waitS = Number(opt('wait') ?? 0);

  // Wait (optionally) for the deploy to show the commit — never for a wrong one to "win".
  const deadline = Date.now() + waitS * 1000;
  for (;;) {
    let live = '(unreachable)';
    try { live = (await (await fetch(`${url}version.json?t=${Date.now()}`, { cache: 'no-store' })).json()).sha ?? '(no sha)'; } catch { /* reported by the flow */ }
    if (live.startsWith(sha) || Date.now() >= deadline) { if (!live.startsWith(sha)) console.warn(`[smoke] live version.json says ${live}, expected ${sha}`); break; }
    console.log(`[smoke] live ${live.slice(0, 7)} ≠ ${sha.slice(0, 7)} — waiting`);
    await new Promise((r) => setTimeout(r, 15_000));
  }

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const projects = opt('project') ? ['--project', opt('project')] : [];
  const playwright = ['playwright', 'test', '-c', 'playwright.smoke.config.js', ...projects, ...pass];
  const needsDisplay = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && opt('project') !== 'webgl2';
  let cmd = 'npx';
  let args = playwright;
  if (needsDisplay) {
    if (spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' }).error) die('no display and no xvfb-run (apt-get install xvfb): the webgpu project is headed');
    cmd = 'xvfb-run';
    args = ['-a', '--server-args=-screen 0 1600x1000x24', 'npx', ...playwright];
  }
  const started = Date.now();
  const r = spawnSync(cmd, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      SMOKE_URL: url,
      SMOKE_SHA: sha,
      SMOKE_OUT: out,
      ...(flag('real-gpu') ? { SMOKE_REAL_GPU: '1' } : {}),
      ...(opt('inject') ? { SMOKE_INJECT: opt('inject') } : {})
    }
  });
  console.log(`\n[smoke] ${r.status === 0 ? 'PASS' : 'FAIL'} — ${url} expecting ${sha} — ${((Date.now() - started) / 60000).toFixed(1)} min — results in ${out}`);
  process.exit(r.status ?? 1);
}
