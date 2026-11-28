#!/usr/bin/env node
/**
 * release-report.mjs — `npm run release:report` (#279): the "State of the App".
 *
 * Reads what `npm run test:smoke` left in its results directory (meta.json,
 * flows/*.json, playwright.json, screenshots/) and writes
 * <dir>/STATE_OF_THE_APP.md: the deployed URL and full commit SHA, a per-flow
 * console / network / GPU table, every allowlisted and every transient entry
 * with its reason, test counts, browser + GPU, and the screenshots of the
 * LIVE app. The directory is the evidence: CI uploads it as an artifact and
 * pastes the report into the job summary.
 *
 *   --dir <dir>            smoke results (default smoke-results/)
 *   --out <file>           report path (default <dir>/STATE_OF_THE_APP.md)
 *   --ci-run <label=url>   a CI run to link (repeatable): Validate, build, …
 *   --suite <name=json>    another Playwright JSON report to count (repeatable)
 *   --known <file>         Markdown bullets: known open problems, verbatim
 *   --verdict <GO|NO-GO>   the human's call; without it the report only says
 *                          NO-GO when the smoke is red, "undecided" otherwise
 *
 * The report never says GO on its own: the owner's real-GPU pass, five green
 * Validate runs and the open problems are a person's judgement
 * (docs/RELEASE.md → Release gate).
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The order flows appear in, and the screenshots the issue's gate asks for. */
export const FLOW_ORDER = [
  'identity', 'boot-webgl2', 'boot-webgpu', 'no-webgpu-card', 'operator', 'benches-webgl2', 'benches-webgpu',
  'lab-modes', 'share-link-v2', 'share-link-v1', 'lab-json-drop', 'tour', 'analysis', 'circuit', 'telemetry-export', 'service-worker'
];
export const KINDS = [
  ['console-error', 'console'], ['page-error', 'page'], ['request-failed', 'req failed'],
  ['http-error', 'HTTP ≥ 400'], ['third-party', '3rd-party'], ['gpu-error', 'GPU']
];
/** [label, predicate on a screenshot's project + flow + file name] */
export const REQUIRED_SHOTS = [
  ['overview, WebGL2', (s) => s.flow === 'boot-webgl2' && /overview/.test(s.file)],
  ['overview, WebGPU', (s) => s.flow === 'boot-webgpu' && /overview/.test(s.file)],
  ['every bench, WebGL2', (s, ctx) => s.flow === 'benches-webgl2' && ctx.benches.length >= 16 && ctx.benches.every((b) => ctx.has('benches-webgl2', b))],
  ['every bench, WebGPU', (s, ctx) => s.flow === 'benches-webgpu' && ctx.benches.length >= 16 && ctx.benches.every((b) => ctx.has('benches-webgpu', b))],
  ['the no-WebGPU card', (s) => s.flow === 'no-webgpu-card' && /--card\.png$/.test(s.file)],
  ['offline reload', (s) => s.flow === 'service-worker' && /offline-reload/.test(s.file)]
];

const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const clip = (s, n = 220) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const order = (flow) => { const i = FLOW_ORDER.indexOf(flow); return i < 0 ? FLOW_ORDER.length : i; };

/** Counts for the cell of one flow × one event kind. */
export function cell(events, kind) {
  const of = events.filter((e) => e.kind === kind);
  const fatal = of.filter((e) => !e.allowed).length;
  const allowed = of.length - fatal;
  return allowed ? `${fatal} (+${allowed} allowed)` : String(fatal);
}

/** Playwright JSON → { passed, failed, skipped, flaky, durationMs }. */
export function countTests(report) {
  const s = report?.stats ?? {};
  return {
    passed: s.expected ?? 0, failed: s.unexpected ?? 0, skipped: s.skipped ?? 0, flaky: s.flaky ?? 0,
    durationMs: s.duration ?? 0
  };
}

/**
 * @param {{
 *   meta: any, flows: any[], playwright?: any,
 *   suites?: { name: string, report: any }[], ciRuns?: { label: string, url: string }[],
 *   known?: string, verdict?: string, dir?: string, generatedAt?: string
 * }} input
 */
export function buildReport({ meta, flows, playwright, suites = [], ciRuns = [], known = '', verdict = '', generatedAt = new Date().toISOString() }) {
  const sorted = [...flows].sort((a, b) => order(a.flow) - order(b.flow) || a.project.localeCompare(b.project));
  const live = meta.version?.sha ?? '(version.json unreadable)';
  const shaOk = !!meta.expectedSha && live.startsWith(meta.expectedSha);
  const allEvents = sorted.flatMap((f) => f.events.map((e) => ({ ...e, flow: f.flow, project: f.project })));
  const fatal = allEvents.filter((e) => ['console-error', 'page-error', 'request-failed', 'http-error', 'third-party', 'gpu-error'].includes(e.kind) && !e.allowed);
  const allowlisted = allEvents.filter((e) => e.allowed);
  const transient = allEvents.filter((e) => e.kind === 'transient-5xx');
  const failedFlows = sorted.filter((f) => f.status === 'failed');
  const tests = playwright ? countTests(playwright) : null;
  const smokeGreen = sorted.length > 0 && failedFlows.length === 0 && fatal.length === 0 && shaOk && (!tests || (tests.failed === 0 && tests.flaky === 0));
  const missingFlows = FLOW_ORDER.filter((id) => !sorted.some((f) => f.flow === id));

  // Screenshots, with the evidence checklist.
  const shots = sorted.flatMap((f) => (f.screenshots ?? []).map((file) => ({ flow: f.flow, project: f.project, file })));
  const benches = sorted.find((f) => f.flow === 'benches-webgl2')?.facts?.benches ?? sorted.find((f) => f.flow === 'benches-webgpu')?.facts?.benches ?? [];
  const ctx = { benches, has: (flow, bench) => shots.some((s) => s.flow === flow && s.file.endsWith(`--${bench}.png`)) };
  const evidence = REQUIRED_SHOTS.map(([label, ok]) => [label, shots.some((s) => ok(s, ctx))]);

  const gpuFlow = sorted.find((f) => f.flow === 'boot-webgpu');
  const adapter = gpuFlow?.facts?.adapter;
  const ua = gpuFlow?.facts?.['user agent'] ?? sorted.find((f) => f.facts?.['user agent'])?.facts?.['user agent'];
  const chrome = /Chrome\/([\d.]+)/.exec(ua ?? '')?.[1];

  const L = [];
  const sayVerdict = verdict
    ? verdict.toUpperCase()
    : !smokeGreen ? 'NO-GO (the smoke is red)' : 'undecided — the smoke is green; the owner items below are a person\'s call';
  L.push(`# State of the App — \`${String(live).slice(0, 7)}\``, '');
  L.push(`**Verdict: ${sayVerdict}**`, '');
  L.push('| | |', '|---|---|');
  L.push(`| Deployed URL | ${meta.url} |`);
  L.push(`| Commit (live \`version.json\`) | \`${live}\` |`);
  L.push(`| Expected commit (\`--sha\`) | \`${meta.expectedSha || '(none)'}\` — ${shaOk ? 'matches' : '**DOES NOT MATCH**'} |`);
  L.push(`| Built | ${meta.version?.builtAt ?? '?'} from \`${meta.version?.ref ?? '?'}\`${meta.version?.dirty ? ' (dirty tree)' : ''}, base \`${meta.version?.base ?? '?'}\` |`);
  L.push(`| Smoke run | ${meta.startedAt}, report generated ${generatedAt} |`);
  L.push(`| Browser | Chromium${chrome ? ` ${chrome}` : ''}, Playwright ${meta.playwright}, Node ${meta.node} |`);
  L.push(`| GPU | ${meta.realGpu ? '**real GPU**' : 'software (SwiftShader)'}${adapter ? ` — adapter: ${[adapter.vendor, adapter.architecture, adapter.device, adapter.description].filter(Boolean).join(' / ') || '(unnamed)'}${adapter.isFallbackAdapter ? ', fallback adapter' : ''}` : ' — WebGPU flow did not run'} |`);
  if (meta.inject) L.push(`| Self-test | fault injected on purpose: \`${meta.inject}\` — this run is expected to be red |`);
  L.push('');

  L.push('## Smoke result', '');
  if (tests) L.push(`**${tests.passed} passed, ${tests.failed} failed, ${tests.skipped} skipped, ${tests.flaky} flaky** — ${sorted.length} flows, ${(tests.durationMs / 60000).toFixed(1)} min, retries off.`, '');
  L.push(`Unallowlisted console / page / network / GPU events: **${fatal.length}**. Allowlisted: ${allowlisted.length}. Transient 5xx (retried once, recovered): ${transient.length}.`, '');
  if (missingFlows.length) L.push(`> Flows that did not run: ${missingFlows.join(', ')}`, '');
  L.push('### Per flow', '');
  L.push(`| Flow | Project | Result | s | ${KINDS.map(([, h]) => h).join(' | ')} | 5xx retried | warnings |`);
  L.push(`|---|---|---|---:|${KINDS.map(() => '---:').join('|')}|---:|---:|`);
  for (const f of sorted) {
    L.push(`| ${f.flow} | ${f.project} | ${f.status === 'passed' ? 'pass' : `**${f.status}**`} | ${Math.round(f.durationMs / 1000)} | ${KINDS.map(([k]) => cell(f.events, k)).join(' | ')} | ${f.counts?.transient ?? 0} | ${f.counts?.warnings ?? 0} |`);
  }
  L.push('');
  for (const f of failedFlows) {
    L.push(`<details><summary>${f.flow} (${f.project}) failed</summary>`, '', '```', f.error ?? '(no message)', '```', '');
    for (const e of f.events.filter((x) => !x.allowed && x.kind !== 'console-warning' && x.kind !== 'transient-5xx')) L.push(`- \`${e.kind}\` ${esc(clip(e.text, 300))}`);
    L.push('', '</details>', '');
  }

  L.push('### Allowlisted entries', '');
  if (!allowlisted.length) L.push('None.', '');
  else {
    L.push('Source of truth: `e2e/smoke/allowlist.json`. Each is listed here with the reason it is allowed.', '', '| Flow | Kind | Event | Reason |', '|---|---|---|---|');
    for (const e of allowlisted) L.push(`| ${e.flow} (${e.project}) | ${e.kind} | \`${esc(clip(e.text, 120))}\` | ${esc(e.allowed)} |`);
    L.push('');
  }
  L.push('### Transient 5xx (retried once)', '');
  if (!transient.length) L.push('None.', '');
  else {
    for (const e of transient) L.push(`- ${e.flow} (${e.project}): ${esc(e.text)}`);
    L.push('');
  }
  const warnCounts = new Map();
  for (const e of allEvents.filter((x) => x.kind === 'console-warning')) {
    const key = e.text.replace(/\[\.WebGL-0x[0-9a-f]+\]/, '[.WebGL-…]').replace(/\(this message will no longer repeat\)/, '').trim();
    warnCounts.set(key, (warnCounts.get(key) ?? 0) + 1);
  }
  L.push('### Console warnings (listed, never fatal)', '');
  if (!warnCounts.size) L.push('None.', '');
  else {
    L.push('| Count | Warning |', '|---:|---|');
    for (const [text, n] of [...warnCounts].sort((a, b) => b[1] - a[1]).slice(0, 15)) L.push(`| ${n} | \`${esc(clip(text, 160))}\` |`);
    L.push('');
  }

  L.push('### Notes the flows recorded', '');
  const noted = sorted.filter((f) => f.notes?.length);
  if (!noted.length) L.push('None.', '');
  for (const f of noted) for (const n of f.notes) L.push(`- ${f.flow} (${f.project}): ${esc(n)}`);
  if (noted.length) L.push('');

  L.push('## Test results', '');
  L.push('| Command | Passed | Failed | Skipped | Flaky |', '|---|---:|---:|---:|---:|');
  if (tests) L.push(`| \`npm run test:smoke -- --url ${meta.url} --sha ${String(meta.expectedSha).slice(0, 7)}\` | ${tests.passed} | ${tests.failed} | ${tests.skipped} | ${tests.flaky} |`);
  for (const { name, report } of suites) {
    const t = countTests(report);
    L.push(`| ${name} | ${t.passed} | ${t.failed} | ${t.skipped} | ${t.flaky} |`);
  }
  L.push('');
  const runs = [...ciRuns];
  if (meta.ci?.runId) runs.unshift({ label: 'this CI run', url: `${meta.ci.server}/${meta.ci.repo}/actions/runs/${meta.ci.runId}` });
  if (runs.length) { L.push('CI runs:', ''); for (const r of runs) L.push(`- ${r.label}: ${r.url}`); L.push(''); }

  L.push('## Screenshots of the live app', '');
  L.push(`Taken by the smoke from ${meta.url} (not localhost).`, '', '| Required | Present |', '|---|---|');
  for (const [label, ok] of evidence) L.push(`| ${label} | ${ok ? 'yes' : '**MISSING**'} |`);
  L.push('');
  const byFlow = new Map();
  for (const s of shots) { const k = `${s.flow} (${s.project})`; byFlow.set(k, [...(byFlow.get(k) ?? []), s.file]); }
  for (const [k, files] of byFlow) {
    L.push(`<details><summary>${k} — ${files.length}</summary>`, '');
    for (const file of files) L.push(`![${basename(file, '.png')}](${file})`);
    L.push('', '</details>', '');
  }

  L.push('## Known open problems', '');
  L.push(known.trim() || '_None recorded with `--known`._', '');
  L.push('## Not covered by this run', '');
  L.push('- A real GPU (Chrome / Edge) unless `--real-gpu` was used: this run is software-rendered if the table above says so.', '- Firefox, Safari, a real touch device, hardware transports (only `?mockHardware=1` is exercised).');
  L.push('');
  return `${L.join('\n')}\n`;
}

function arg(argv, name) { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; }
function all(argv, name) { return argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : [])); }

export function loadResults(dir) {
  const meta = readJson(join(dir, 'meta.json'));
  const flowDir = join(dir, 'flows');
  const flows = existsSync(flowDir) ? readdirSync(flowDir).filter((f) => f.endsWith('.json')).map((f) => readJson(join(flowDir, f))) : [];
  const pw = join(dir, 'playwright.json');
  return { meta, flows, playwright: existsSync(pw) ? readJson(pw) : undefined };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const dir = resolve(arg(argv, 'dir') ?? 'smoke-results');
  if (!existsSync(join(dir, 'meta.json'))) {
    console.error(`[release:report] ${dir}/meta.json not found — run \`npm run test:smoke -- --url … --sha …\` first`);
    process.exit(2);
  }
  const pair = (s) => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)]; };
  const input = loadResults(dir);
  const md = buildReport({
    ...input,
    suites: all(argv, 'suite').map((s) => { const [name, p] = pair(s); return { name, report: readJson(resolve(p)) }; }),
    ciRuns: all(argv, 'ci-run').map((s) => { const [label, url] = pair(s); return { label, url }; }),
    known: arg(argv, 'known') ? readFileSync(resolve(arg(argv, 'known')), 'utf8') : '',
    verdict: arg(argv, 'verdict') ?? ''
  });
  const out = resolve(arg(argv, 'out') ?? join(dir, 'STATE_OF_THE_APP.md'));
  writeFileSync(out, md);
  console.log(`[release:report] wrote ${relative(process.cwd(), out)} (${input.flows.length} flows)`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    // Images are relative paths into the artifact; the summary shows the text.
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, md.replace(/^!\[.*\]\(screenshots\/.*\)\n/gm, ''), { flag: 'a' });
  }
}
