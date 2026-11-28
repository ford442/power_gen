#!/usr/bin/env node
/**
 * release-resolve.mjs — which commits static.yml may deploy (#278).
 *
 * A commit is *verified* when the `Validate` workflow has a successful run
 * for that exact SHA — or when it is a build-wasm.yml bot commit (message
 * "ci: update sim_core WASM artefacts…", touching only src/wasm/sim-core/)
 * whose parent is verified. The bot pushes with GITHUB_TOKEN, which starts no
 * workflow, so without this rule a rebuilt binary would never reach preview.
 *
 *   preview     --preview <ref> (default: the main HEAD)
 *   production  --production <ref>, else the newest v* tag, else
 *               config/release.json `production`
 * Both must be verified, or the script exits 1 and nothing deploys.
 *
 * Production has one more gate (#279): a commit that is not already live there
 * needs a green `release-smoke/preview` status — the smoke that ran against it
 * on the preview URL (scripts/lib/promotion-gate.mjs). A red or missing smoke
 * exits 1 and production stays where it is.
 *
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY; PAGES_ORIGIN (default
 * https://<owner>.github.io) to read what production serves now. Writes
 * preview_sha / production_sha to $GITHUB_OUTPUT when set.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promotionGate } from './lib/promotion-gate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
if (!repo || !token) { console.error('GITHUB_REPOSITORY and GITHUB_TOKEN are required'); process.exit(2); }

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] || '' : ''; };
const BOT_MESSAGE = /^ci: update sim_core WASM artefacts/;
const VALIDATE_WORKFLOW = 'validate.yml';

async function api(path) {
  const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }
  });
  if (!res.ok) throw new Error(`GET ${path} → ${res.status} ${await res.text()}`);
  return res.json();
}

const sha = async (ref) => (await api(`commits/${encodeURIComponent(ref)}`)).sha;

/** @returns {Promise<string | null>} why `commit` is verified, or null */
export async function verified(commitSha, depth = 0) {
  const runs = await api(`actions/workflows/${VALIDATE_WORKFLOW}/runs?head_sha=${commitSha}&status=success&per_page=1`);
  const run = runs.workflow_runs?.[0];
  if (run) return `Validate run ${run.html_url}`;
  if (depth > 3) return null;
  const c = await api(`commits/${commitSha}`);
  const onlyWasm = (c.files ?? []).every((f) => f.filename.startsWith('src/wasm/sim-core/'));
  if (BOT_MESSAGE.test(c.commit.message) && onlyWasm && c.parents.length === 1) {
    const why = await verified(c.parents[0].sha, depth + 1);
    return why && `WASM bot commit on ${c.parents[0].sha.slice(0, 7)} (${why})`;
  }
  return null;
}

async function newestTag() {
  const tags = await api('tags?per_page=100');
  const v = tags.filter((t) => /^v\d+(\.\d+)*$/.test(t.name))
    .sort((a, b) => b.name.slice(1).localeCompare(a.name.slice(1), undefined, { numeric: true }));
  return v[0]?.name ?? '';
}

const cfg = JSON.parse(readFileSync(join(ROOT, 'config/release.json'), 'utf8'));
const previewRef = arg('preview') || 'main';
const productionRef = arg('production') || (await newestTag()) || cfg.production;

const out = {};
let ok = true;
for (const [name, ref] of [['preview', previewRef], ['production', productionRef]]) {
  const s = await sha(ref);
  const why = await verified(s);
  console.log(`${name.padEnd(10)} ${ref} = ${s}: ${why ?? 'NOT VERIFIED — no successful Validate run for this SHA'}`);
  if (!why) ok = false;
  out[`${name}_sha`] = s;
}

// Production: what is live now, and has the smoke blessed the commit that would replace it?
{
  const origin = process.env.PAGES_ORIGIN || `https://${repo.split('/')[0]}.github.io`;
  let live = null;
  try {
    const res = await fetch(`${origin}${cfg.productionPath}version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) live = (await res.json()).sha ?? null;
  } catch { /* unreachable → treated as "unknown", which is gated */ }
  const statuses = await api(`commits/${out.production_sha}/statuses?per_page=100`).catch(() => []);
  const gate = promotionGate({ productionSha: out.production_sha, liveProductionSha: live, statuses });
  console.log(`${'gate'.padEnd(10)} production: ${gate.ok ? 'OK' : 'BLOCKED'} — ${gate.reason}`);
  if (!gate.ok) ok = false;
}
out.production_path = cfg.productionPath;
out.preview_path = cfg.previewPath;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(out).map(([k, v]) => `${k}=${v}\n`).join(''));
process.exit(ok ? 0 : 1);
