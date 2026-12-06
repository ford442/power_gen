/**
 * error-boundary — the inline script in src/index.html (#281).
 *
 * It is the one place a failure becomes a visible message with a Reload
 * button, so it is tested from its own text: the script is cut out of
 * index.html and run in a `node:vm` sandbox with a minimal DOM. The browser
 * half (a real lazy chunk answering 404, a real reload) is e2e/edge-cases.spec.js.
 *
 *   1. install: listeners in the capture phase, idempotent, exposed API
 *   2. uncaught error / rejection: banner (not a blocking card) once the app runs
 *   3. noise it must not show: ResizeObserver, extensions, AbortError, cross-origin
 *   4. lazy-chunk failures (vite:preloadError, rejected import(), failed <link>):
 *      one entry, and the copy says "updated" / "offline" when that is the cause
 *   5. nothing can run (the entry <script> fails): a full-screen card
 *   6. an error before the first renderer: banner now, "did not start" card after
 *      the grace period — unless the renderer came up or its own card is showing
 *   7. actions: Reload reloads, Dismiss removes, details carry the message
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import vm from 'node:vm';
import { ROOT } from '../test-harness.mjs';

const html = readFileSync(join(ROOT, 'src/index.html'), 'utf8');
const SCRIPT = /<script id="error-boundary">([\s\S]*?)<\/script>/.exec(html)?.[1];

/** Just enough DOM for the boundary: it builds elements and reads two ids and one meta tag. */
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.style = { cssText: '' };
    this.dataset = {};
    this.children = [];
    this.listeners = {};
    this._text = '';
    this.id = '';
    this.parent = null;
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } }
  appendChild(k) { this.append(k); return k; }
  setAttribute(k, v) { this[`attr:${k}`] = v; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  click() { this.listeners.click?.(); }
  focus() { this.focused = true; }
  remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  find(pred) {
    if (pred(this)) return this;
    for (const c of this.children) { const f = c.find(pred); if (f) return f; }
    return null;
  }
}

function makeEnv({ buildSha = 'aaaaaaa', live = { ok: true, sha: 'aaaaaaa' }, online = true } = {}) {
  const body = new El('body');
  const listeners = {};
  const timers = [];
  const reloads = [];
  const document = {
    body,
    documentElement: body,
    baseURI: 'https://example.test/power_gen/',
    createElement: (tag) => new El(tag),
    getElementById: (id) => body.find((e) => e.id === id),
    querySelector: (sel) => (sel === 'meta[name="build-sha"]' && buildSha ? { content: buildSha } : null)
  };
  const window = {
    addEventListener: (type, fn, capture) => { (listeners[type] ??= []).push({ fn, capture: !!capture }); }
  };
  window.window = window;
  const sandbox = {
    window, document, URL, Map, Promise, String, Array, Set, Error, Event,
    navigator: { onLine: online },
    location: { reload: () => reloads.push(1) },
    fetch: async () => ({ ok: live.ok, json: async () => ({ sha: live.sha }) }),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }
  };
  vm.createContext(sandbox);
  vm.runInContext(SCRIPT, sandbox);
  return {
    window, document, body, timers, reloads, listeners,
    boundary: () => window.segErrorBoundary,
    card: () => document.getElementById('app-error'),
    button: (id) => document.getElementById('app-error')?.find((e) => e.id === id),
    /** Fire a window listener the way the browser would. */
    fire: (type, event) => (listeners[type] ?? []).forEach((l) => l.fn(event)),
    settle: () => new Promise((r) => setImmediate(r))
  };
}

describe('error boundary — the inline script', () => {
  it('is in index.html, classic (not a module), before the entry script', () => {
    assert.ok(SCRIPT, 'no <script id="error-boundary"> in src/index.html');
    const at = html.indexOf('<script id="error-boundary">');
    assert.ok(at > 0 && at < html.indexOf('<script type="module" src="main.ts">'), 'must run before main.ts');
    assert.ok(!/<script id="error-boundary"[^>]*type=/.test(html), 'a module script would not be there for a failed entry');
  });

  describe('1. install', () => {
    it('listens for error (capture), unhandledrejection and vite:preloadError', () => {
      const env = makeEnv();
      assert.ok(env.listeners.error?.[0].capture, 'resource errors do not bubble: error must be a capture listener');
      assert.equal(env.listeners.unhandledrejection?.length, 1);
      assert.equal(env.listeners['vite:preloadError']?.length, 1);
      assert.equal(typeof env.boundary().report, 'function');
    });
    it('a second copy of the script does not register twice', () => {
      const env = makeEnv();
      const sandbox = { window: env.window, document: env.document };
      vm.createContext(sandbox);
      vm.runInContext(SCRIPT, sandbox);
      assert.equal(env.listeners.error.length, 1);
    });
    it('shows nothing until something fails', () => {
      assert.equal(makeEnv().card(), null);
    });
  });

  describe('2. uncaught errors after the app is running', () => {
    let env;
    beforeEach(() => { env = makeEnv(); env.window.currentRenderer = 'webgpu'; });

    it('an uncaught exception shows a banner with Reload — not a blocking card', () => {
      env.fire('error', { target: env.window, error: new TypeError('x is not a function'), message: 'x is not a function', filename: 'https://example.test/a.js' });
      const card = env.card();
      assert.ok(card, 'no message');
      assert.equal(card.dataset.fatal, '0');
      assert.match(card.textContent, /Something went wrong/);
      assert.match(card.textContent, /x is not a function/);
      assert.ok(env.button('app-error-reload'), 'no Reload button');
      assert.ok(env.button('app-error-dismiss'), 'a banner can be dismissed');
      assert.equal(card['attr:role'], 'alert');
      assert.ok(!/inset:0/.test(card.style.cssText), 'a banner must not cover the canvas');
    });
    it('an unhandled rejection is shown too, even for a plain string', () => {
      env.fire('unhandledrejection', { reason: 'plain string' });
      assert.match(env.card().textContent, /plain string/);
    });
    it('the same error 100 times is one entry with a count, not 100 banners', () => {
      for (let i = 0; i < 100; i++) env.fire('unhandledrejection', { reason: new Error('boom') });
      assert.equal(env.boundary().entries.length, 1);
      assert.equal(env.boundary().entries[0].count, 100);
      assert.equal(env.body.children.filter((c) => c.id === 'app-error').length, 1);
    });
    it('distinct errors are listed, capped so a runaway loop cannot grow the DOM', () => {
      for (let i = 0; i < 40; i++) env.fire('unhandledrejection', { reason: new Error(`e${i}`) });
      assert.ok(env.boundary().entries.length <= 6, String(env.boundary().entries.length));
    });
  });

  describe('3. noise it must not show', () => {
    let env;
    beforeEach(() => { env = makeEnv(); env.window.currentRenderer = 'webgpu'; });
    const quiet = (label, event, type = 'error') => it(label, () => {
      env.fire(type, typeof event === 'function' ? event() : event);
      assert.equal(env.card(), null, env.card()?.textContent);
    });
    quiet('ResizeObserver loop notices', () => ({ target: env.window, message: 'ResizeObserver loop completed with undelivered notifications.' }));
    quiet('an extension\'s script', { target: undefined, error: new Error('hook'), message: 'hook', filename: 'chrome-extension://abc/content.js' });
    quiet('an extension (Firefox)', { target: undefined, error: new Error('hook'), message: 'hook', filename: 'moz-extension://abc/content.js' });
    quiet('a cross-origin "Script error." with no file', { target: undefined, message: 'Script error.', filename: '' });
    quiet('a cancelled fetch (AbortError)', { reason: Object.assign(new Error('aborted'), { name: 'AbortError' }) }, 'unhandledrejection');
    it('a failed <img> is not a lab failure', () => {
      env.fire('error', { target: new El('img') });
      assert.equal(env.card(), null);
    });
  });

  describe('4. a lazy chunk fails to load', () => {
    it('vite:preloadError shows the chunk message and still lets the caller\'s catch run (never preventDefault)', async () => {
      const env = makeEnv();
      env.window.currentRenderer = 'webgpu';
      let prevented = false;
      env.fire('vite:preloadError', { payload: new TypeError('Failed to fetch dynamically imported module: https://x/assets/analysis-panel-abc.js'), preventDefault: () => { prevented = true; } });
      await env.settle();
      assert.equal(prevented, false);
      assert.match(env.card().textContent, /Part of the lab could not be loaded|The lab was updated/);
      assert.ok(env.button('app-error-reload'));
    });
    it('the rejected import() is the same entry, not a second banner', () => {
      const env = makeEnv();
      env.window.currentRenderer = 'webgpu';
      env.fire('vite:preloadError', { payload: new TypeError('Failed to fetch dynamically imported module: https://x/a.js') });
      env.fire('unhandledrejection', { reason: new TypeError('Failed to fetch dynamically imported module: https://x/a.js') });
      env.fire('unhandledrejection', { reason: new TypeError('error loading dynamically imported module: https://x/b.js') });
      assert.equal(env.boundary().entries.length, 1);
      assert.equal(env.boundary().entries[0].kind, 'chunk');
      assert.equal(env.boundary().entries[0].count, 3, 'the preload event and both rejections fold into one');
      assert.ok(env.boundary().entries[0].detail.includes('b.js'), 'the second URL is kept in the details');
    });
    it('a failed <link rel=modulepreload> counts', () => {
      const env = makeEnv();
      env.window.currentRenderer = 'webgpu';
      const link = Object.assign(new El('link'), { rel: 'modulepreload', href: 'https://x/assets/chunk-1.js' });
      env.fire('error', { target: link });
      assert.equal(env.boundary().entries[0].kind, 'chunk');
    });
    it('when a newer build is live the message says the lab was updated', async () => {
      const env = makeEnv({ buildSha: 'aaaaaaa', live: { ok: true, sha: 'bbbbbbb' } });
      env.window.currentRenderer = 'webgpu';
      env.fire('vite:preloadError', { payload: new TypeError('Failed to fetch dynamically imported module: https://x/a.js') });
      await env.settle();
      assert.match(env.card().textContent, /The lab was updated/);
      assert.match(env.card().textContent, /newer version was published/);
    });
    it('when the build is unchanged and the network is gone it says so', async () => {
      const env = makeEnv({ online: false });
      env.window.currentRenderer = 'webgpu';
      env.fire('vite:preloadError', { payload: new TypeError('Failed to fetch dynamically imported module: https://x/a.js') });
      await env.settle();
      assert.match(env.card().textContent, /You appear to be offline/);
    });
    it('a build without a stamp (dev) keeps the generic message', async () => {
      const env = makeEnv({ buildSha: '' });
      env.window.currentRenderer = 'webgpu';
      env.fire('vite:preloadError', { payload: new TypeError('Failed to fetch dynamically imported module: https://x/a.js') });
      await env.settle();
      assert.match(env.card().textContent, /Part of the lab could not be loaded/);
    });
  });

  describe('5. the entry script itself fails', () => {
    it('a full-screen card, because nothing else on the page can run', () => {
      const env = makeEnv();
      const script = Object.assign(new El('script'), { type: 'module', src: 'https://x/assets/index-abc.js' });
      env.fire('error', { target: script });
      const card = env.card();
      assert.equal(card.dataset.fatal, '1');
      assert.ok(/inset:0/.test(card.style.cssText));
      assert.match(card.textContent, /Part of the lab could not be loaded|The lab was updated|offline/);
      assert.ok(env.button('app-error-reload')?.focused, 'Reload has focus');
      assert.equal(env.button('app-error-dismiss'), null, 'a dead page has nothing to go back to');
    });
    it('a lazy-chunk <script> failing after the app runs is not fatal', () => {
      const env = makeEnv();
      env.window.currentRenderer = 'webgl2';
      const script = Object.assign(new El('script'), { type: 'module', src: 'https://x/assets/late.js' });
      env.fire('error', { target: script });
      assert.equal(env.card().dataset.fatal, '0');
    });
  });

  describe('6. an error before the first renderer', () => {
    it('is a banner at once and becomes the "did not start" card after the grace period', () => {
      const env = makeEnv();
      env.fire('error', { target: env.window, error: new Error('init exploded'), message: 'init exploded', filename: 'https://example.test/a.js' });
      assert.equal(env.card().dataset.fatal, '0', 'an optional failure must not block a working app');
      assert.equal(env.timers.length, 1);
      assert.ok(env.timers[0].ms >= 5000 && env.timers[0].ms <= 15000, `grace ${env.timers[0].ms} ms`);
      env.timers[0].fn();
      assert.equal(env.card().dataset.fatal, '1');
      assert.match(env.card().textContent, /The lab did not start/);
      assert.match(env.card().textContent, /init exploded/);
    });
    it('stays a banner when the renderer came up in the meantime', () => {
      const env = makeEnv();
      env.fire('error', { target: env.window, error: new Error('late optional thing'), message: 'x', filename: 'https://example.test/a.js' });
      env.window.currentRenderer = 'webgl2';
      env.timers[0].fn();
      assert.equal(env.card().dataset.fatal, '0');
    });
    it('stays a banner when the renderer\'s own failure card is showing', () => {
      const env = makeEnv();
      env.fire('error', { target: env.window, error: new Error('init exploded'), message: 'x', filename: 'https://example.test/a.js' });
      const hard = new El('div');
      hard.id = 'webgpu-hard-fail';
      env.body.append(hard);
      env.timers[0].fn();
      assert.equal(env.card().dataset.fatal, '0', 'two cards on top of each other');
    });
  });

  describe('7. actions', () => {
    it('Reload reloads the page', () => {
      const env = makeEnv();
      env.window.currentRenderer = 'webgpu';
      env.boundary().report('error', new Error('x'));
      env.button('app-error-reload').click();
      assert.equal(env.reloads.length, 1);
    });
    it('Dismiss removes the banner; the same error does not nag again', () => {
      const env = makeEnv();
      env.window.currentRenderer = 'webgpu';
      env.boundary().report('error', new Error('x'));
      env.button('app-error-dismiss').click();
      assert.equal(env.card(), null);
      env.boundary().report('error', new Error('x'));
      assert.equal(env.card(), null, 'a dismissed error came back');
      env.boundary().report('error', new Error('a different one'));
      assert.ok(env.card(), 'a new error must show');
    });
    it('the details carry the stack (bounded) so a bug report has something to quote', () => {
      const env = makeEnv();
      env.window.currentRenderer = 'webgpu';
      const err = new Error('deep');
      err.stack = `Error: deep\n${'    at f (a.js:1:1)\n'.repeat(50)}`;
      env.boundary().report('error', err);
      const detail = env.boundary().entries[0].detail;
      assert.ok(detail.includes('Error: deep') && detail.split('\n').length <= 10, detail);
    });
    it('uses textContent only — an error message cannot inject markup', () => {
      assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(SCRIPT));
    });
  });
});
