// State of the App (#279): the report is built from the smoke's flow records.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, cell, countTests, FLOW_ORDER } from '../release-report.mjs';

const SHA = 'c'.repeat(40);
const BENCHES = ['seg', 'heron', 'kelvin', 'solar', 'peltier', 'mhd', 'maglev', 'homopolar', 'halbach-viz', 'pulse-coil', 'transformer', 'vdg', 'hall', 'lorentz-sled', 'jumping-ring', 'drop-tube'];
const meta = (over = {}) => ({
  url: 'https://x.test/app/preview/', expectedSha: SHA.slice(0, 7), startedAt: '2026-11-28T00:00:00Z', playwright: '1.64.1', node: 'v22', realGpu: false, inject: null,
  version: { sha: SHA, builtAt: '2026-11-27T00:00:00Z', ref: 'main', base: '/app/preview/', dirty: false }, ...over
});
const flow = (id, over = {}) => ({
  flow: id, project: id.endsWith('webgpu') ? 'webgpu' : 'webgl2', status: 'passed', durationMs: 5000, notes: [], facts: {}, screenshots: [],
  counts: { fatal: 0, allowlisted: 0, transient: 0, warnings: 0 }, events: [], ...over
});
const full = () => FLOW_ORDER.map((id) => flow(id, {
  screenshots: id === 'benches-webgl2' || id === 'benches-webgpu' ? ['overview', ...BENCHES].map((b) => `screenshots/p/${id}--${b}.png`)
    : id === 'boot-webgl2' || id === 'boot-webgpu' ? [`screenshots/p/${id}--overview.png`]
    : id === 'no-webgpu-card' ? [`screenshots/p/${id}--card.png`]
    : id === 'service-worker' ? [`screenshots/p/${id}--offline-reload.png`] : [],
  facts: id.startsWith('benches') ? { benches: BENCHES } : id === 'boot-webgpu' ? { adapter: { vendor: 'google', architecture: 'swiftshader', device: '', description: '', isFallbackAdapter: true }, 'user agent': 'Mozilla Chrome/150.0.1 Safari' } : {}
}));
const pw = (over = {}) => ({ stats: { expected: 16, unexpected: 0, skipped: 0, flaky: 0, duration: 480000, ...over } });

describe('cell', () => {
  it('counts fatal and allowlisted separately', () => {
    const ev = [{ kind: 'console-error', text: 'a' }, { kind: 'console-error', text: 'b', allowed: 'why' }, { kind: 'http-error', text: 'c' }];
    assert.equal(cell(ev, 'console-error'), '1 (+1 allowed)');
    assert.equal(cell(ev, 'http-error'), '1');
    assert.equal(cell(ev, 'gpu-error'), '0');
  });
});

describe('countTests', () => {
  it('reads Playwright stats', () => {
    assert.deepEqual(countTests(pw({ flaky: 1 })), { passed: 16, failed: 0, skipped: 0, flaky: 1, durationMs: 480000 });
  });
});

describe('buildReport', () => {
  it('a green run names the URL and the full SHA, lists every flow, never says GO', () => {
    const md = buildReport({ meta: meta(), flows: full(), playwright: pw() });
    assert.match(md, /https:\/\/x\.test\/app\/preview\//);
    assert.ok(md.includes(SHA));
    for (const id of FLOW_ORDER) assert.ok(md.includes(`| ${id} |`), id);
    assert.match(md, /Verdict: undecided/);
    assert.doesNotMatch(md, /Verdict: GO/);
    assert.match(md, /16 passed, 0 failed, 0 skipped, 0 flaky/);
    assert.match(md, /software \(SwiftShader\) — adapter: google \/ swiftshader, fallback adapter/);
    assert.doesNotMatch(md, /MISSING/);
  });

  it('a fatal event, a wrong SHA, a flaky test or a missing flow each make it NO-GO', () => {
    const bad = full();
    bad[1] = flow('boot-webgl2', { status: 'failed', error: 'boom', events: [{ kind: 'http-error', text: '404 GET /a.glb' }], counts: { fatal: 1 } });
    assert.match(buildReport({ meta: meta(), flows: bad, playwright: pw({ unexpected: 1 }) }), /Verdict: NO-GO/);
    assert.match(buildReport({ meta: meta({ expectedSha: 'deadbee' }), flows: full(), playwright: pw() }), /DOES NOT MATCH[\s\S]*NO-GO|NO-GO[\s\S]*DOES NOT MATCH/);
    assert.match(buildReport({ meta: meta(), flows: full(), playwright: pw({ flaky: 1 }) }), /Verdict: NO-GO/);
    assert.match(buildReport({ meta: meta(), flows: [], playwright: pw() }), /Verdict: NO-GO/);
  });

  it('allowlisted entries are listed with their reason; transient 5xx are listed', () => {
    const f = full();
    f[3] = flow('no-webgpu-card', { events: [{ kind: 'console-error', text: '[webgpuProbe] FAIL', allowed: 'By design, logged.' }, { kind: 'transient-5xx', text: '503 GET /icons/icon.svg → retry 200' }] });
    const md = buildReport({ meta: meta(), flows: f, playwright: pw() });
    assert.match(md, /\| no-webgpu-card \(webgl2\) \| console-error \| `\[webgpuProbe\] FAIL` \| By design, logged\. \|/);
    assert.match(md, /503 GET \/icons\/icon\.svg → retry 200/);
    assert.match(md, /Verdict: undecided/);
  });

  it('flags a missing required screenshot, and uses a human verdict when given', () => {
    const f = full().map((x) => (x.flow === 'service-worker' ? { ...x, screenshots: [] } : x));
    const md = buildReport({ meta: meta(), flows: f, playwright: pw(), verdict: 'go' });
    assert.match(md, /\| offline reload \| \*\*MISSING\*\* \|/);
    assert.match(md, /Verdict: GO\*\*/);
  });
});
