// The release smoke's collector (#279): the allowlist is the audit trail, so
// its rules are tested here, without a browser — a fake page emits the events.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  ALLOWLIST_PATH, Collector, classify, describeEvents, isThirdParty, loadAllowlist, parseAllowlist, partition
} from '../../e2e/smoke/collector.js';
import { parseArgs } from '../smoke.mjs';

const REASON = 'A real sentence that says why this event is expected.';
const entry = (over = {}) => ({ kind: 'console-error', match: 'boom', reason: REASON, ...over });

/** A page that only emits what the collector listens to. */
function fakePage({ retryStatus = 200 } = {}) {
  const page = new EventEmitter();
  page.retries = [];
  page.isClosed = () => false;
  page.evaluate = async () => page.gpuSnapshot ?? null;
  page.context = () => ({ request: { get: async (url) => { page.retries.push(url); return { status: () => retryStatus }; } } });
  return page;
}
const response = (status, url, method = 'GET') => ({ status: () => status, url: () => url, request: () => ({ method: () => method }) });
const request = (url, method = 'GET') => ({ url: () => url, method: () => method, failure: () => ({ errorText: 'net::ERR_FAILED' }) });
const consoleMsg = (type, text, url = '') => ({ type: () => type, text: () => text, location: () => ({ url }) });

describe('allowlist file', () => {
  it('the shipped allowlist loads, and every entry carries a reason', () => {
    const list = loadAllowlist(ALLOWLIST_PATH);
    assert.ok(list.length >= 1);
    for (const e of list) assert.ok(e.reason.length >= 20, e.source);
  });

  it('refuses an entry without a reason, a known kind, a regex or sane flows', () => {
    assert.throws(() => parseAllowlist({ entries: [entry({ reason: '' })] }), /reason/);
    assert.throws(() => parseAllowlist({ entries: [entry({ reason: 'too short' })] }), /reason/);
    assert.throws(() => parseAllowlist({ entries: [entry({ kind: 'console-warning' })] }), /kind/);
    assert.throws(() => parseAllowlist({ entries: [entry({ match: '(' })] }), /regex/);
    assert.throws(() => parseAllowlist({ entries: [entry({ match: '' })] }), /match/);
    assert.throws(() => parseAllowlist({ entries: [entry({ flows: 'tour' })] }), /flows/);
    assert.throws(() => parseAllowlist({}), /entries/);
  });

  it('allows the two hard-fail errors in the no-WebGPU flow only', () => {
    const list = loadAllowlist();
    const probe = { kind: 'console-error', text: '[webgpuProbe] FAIL {ok: false}' };
    const boot = { kind: 'console-error', text: '[boot] WebGPU hard-fail — WebGL2 not started.' };
    assert.ok(classify(probe, 'no-webgpu-card', list));
    assert.ok(classify(boot, 'no-webgpu-card', list));
    assert.equal(classify(probe, 'boot-webgl2', list), null);
    assert.equal(classify(boot, 'boot-webgpu', list), null);
  });
});

describe('classify', () => {
  it('matches by kind, regex and flow; warnings and transients are never "allowed"', () => {
    const list = parseAllowlist({ entries: [entry({ flows: ['tour'] })] });
    assert.equal(classify({ kind: 'console-error', text: 'a boom b' }, 'tour', list), REASON);
    assert.equal(classify({ kind: 'console-error', text: 'a boom b' }, 'circuit', list), null);
    assert.equal(classify({ kind: 'page-error', text: 'boom' }, 'tour', list), null);
    assert.equal(classify({ kind: 'console-warning', text: 'boom' }, 'tour', list), null);
  });
});

describe('isThirdParty', () => {
  it('only a different network host counts', () => {
    const host = 'ford442.github.io';
    assert.equal(isThirdParty('https://ford442.github.io/power_gen/preview/assets/a.js', host), false);
    assert.equal(isThirdParty('https://fonts.googleapis.com/css2?family=Inter', host), true);
    assert.equal(isThirdParty('https://fonts.gstatic.com/s/x.woff2', host), true);
    assert.equal(isThirdParty('https://ford442.github.io.evil.test/', host), true);
    assert.equal(isThirdParty('http://localhost:4184/', 'localhost:4184'), false);
    assert.equal(isThirdParty('http://localhost:9/', 'localhost:4184'), true);
    for (const u of ['data:image/png;base64,AAAA', 'blob:https://ford442.github.io/x', 'about:blank', 'chrome-extension://x/y', 'not a url']) {
      assert.equal(isThirdParty(u, host), false, u);
    }
  });
});

describe('Collector', () => {
  const mk = (over = {}) => {
    const page = fakePage(over);
    const c = new Collector({ flow: 'tour', appHost: 'ford442.github.io', allowlist: parseAllowlist({ entries: [entry({ match: '^allowed-', flows: ['tour'] })] }) });
    c.watch(page, 'main');
    return { page, c };
  };

  it('a clean page has nothing fatal; warnings are listed', async () => {
    const { page, c } = mk();
    page.emit('console', consoleMsg('log', 'hello'));
    page.emit('console', consoleMsg('warning', 'careful'));
    page.emit('response', response(200, 'https://ford442.github.io/x.js'));
    page.emit('response', response(304, 'https://ford442.github.io/y.js'));
    await c.settle();
    const r = c.result;
    assert.equal(r.fatal.length, 0);
    assert.deepEqual(r.warnings.map((e) => e.text), ['careful']);
  });

  it('console.error, an uncaught exception, a failed request and a 404 are all fatal', async () => {
    const { page, c } = mk();
    page.emit('console', consoleMsg('error', 'bad thing'));
    page.emit('pageerror', new Error('kaboom'));
    page.emit('requestfailed', request('https://ford442.github.io/assets/a.wasm'));
    page.emit('response', response(404, 'https://ford442.github.io/assets/stand.glb'));
    await c.settle();
    assert.deepEqual(c.result.fatal.map((e) => e.kind), ['console-error', 'page-error', 'request-failed', 'http-error']);
    assert.match(describeEvents(c.result.fatal).join('\n'), /404 GET .*stand\.glb/);
  });

  it('an allowlisted event is kept, with its reason, but is not fatal', async () => {
    const { page, c } = mk();
    page.emit('console', consoleMsg('error', 'allowed-by-design'));
    page.emit('console', consoleMsg('error', 'something else'));
    await c.settle();
    assert.equal(c.result.fatal.length, 1);
    assert.equal(c.result.allowlisted.length, 1);
    assert.equal(c.result.allowlisted[0].allowed, REASON);
  });

  it('a request to another host is fatal, once, even when it succeeds', async () => {
    const { page, c } = mk();
    page.emit('request', request('https://fonts.googleapis.com/css2?family=Inter'));
    page.emit('request', request('https://ford442.github.io/ok.js'));
    page.emit('request', request('data:text/plain,hi'));
    await c.settle();
    assert.deepEqual(c.result.fatal.map((e) => `${e.kind} ${e.url}`), ['third-party https://fonts.googleapis.com/css2?family=Inter']);
  });

  it('the browser\'s own "Failed to load resource" line is not counted twice', async () => {
    const { page, c } = mk();
    page.emit('response', response(404, 'https://ford442.github.io/a.png'));
    page.emit('console', consoleMsg('error', 'Failed to load resource: the server responded with a status of 404 ()', 'https://ford442.github.io/a.png'));
    await c.settle();
    assert.deepEqual(c.result.fatal.map((e) => e.kind), ['http-error']);
  });

  it('a 5xx GET is retried once: recovered is reported (transient), not fatal', async () => {
    const { page, c } = mk({ retryStatus: 200 });
    page.emit('response', response(503, 'https://ford442.github.io/icons/icon.svg'));
    await c.settle();
    assert.deepEqual(page.retries, ['https://ford442.github.io/icons/icon.svg']);
    assert.equal(c.result.fatal.length, 0);
    assert.equal(c.result.transient.length, 1);
    assert.match(c.result.transient[0].text, /503 GET .*icon\.svg → retry 200/);
  });

  it('a 5xx that stays a 5xx, or a 5xx POST, is fatal', async () => {
    const { page, c } = mk({ retryStatus: 503 });
    page.emit('response', response(503, 'https://ford442.github.io/a.js'));
    page.emit('response', response(500, 'https://ford442.github.io/api', 'POST'));
    await c.settle();
    assert.equal(c.result.fatal.length, 2);
    assert.equal(c.result.transient.length, 0);
  });

  it('GPU errors: zero is clean, any count is fatal, and only growth is added again', async () => {
    const { page, c } = mk();
    page.gpuSnapshot = { uncaptured: 0, scoped: 0, lost: 0, messages: [] };
    await c.settle();
    assert.equal(c.result.fatal.length, 0);
    page.gpuSnapshot = { uncaptured: 2, scoped: 0, lost: 0, messages: ['validation: x'] };
    await c.readGpuErrors(page);
    await c.readGpuErrors(page);
    assert.equal(c.result.fatal.length, 1);
    assert.match(c.result.fatal[0].text, /uncaptured 2.*validation: x/);
    page.gpuSnapshot = { uncaptured: 2, scoped: 0, lost: 1, messages: ['validation: x'] };
    await c.readGpuErrors(page);
    assert.equal(c.result.fatal.length, 2);
  });

  it('partition separates the four report sections', () => {
    const p = partition([
      { kind: 'console-error', text: 'a' }, { kind: 'console-error', text: 'b', allowed: REASON },
      { kind: 'transient-5xx', text: 'c' }, { kind: 'console-warning', text: 'd' }
    ]);
    assert.deepEqual([p.fatal.length, p.allowlisted.length, p.transient.length, p.warnings.length], [1, 1, 1, 1]);
  });
});

describe('smoke.mjs arguments', () => {
  it('needs a URL and an expected SHA', () => {
    assert.match(parseArgs([]).error, /--url/);
    assert.match(parseArgs(['--url', 'https://x.test/a/']).error, /--sha/);
    assert.match(parseArgs(['--url', 'ftp://x', '--sha', 'abcdef1']).error, /http/);
    assert.match(parseArgs(['--url', 'https://x.test/', '--sha', 'xyz']).error, /hex/);
    assert.match(parseArgs(['--url', 'https://x.test/', '--sha', 'abc']).error, /hex/);
  });

  it('normalises the URL to a trailing slash and the SHA to lower case', () => {
    assert.deepEqual(parseArgs(['--url', 'https://x.test/app', '--sha', 'ABCDEF1']), { url: 'https://x.test/app/', sha: 'abcdef1' });
  });
});
