// @ts-check
/**
 * The release smoke's collector (#279): everything a page says or does wrong,
 * in one place, with one allowlist.
 *
 * Watches, per page:
 *   console-error   console.error(...)  (console warnings are listed, never fatal)
 *   page-error      an uncaught exception / unhandled rejection
 *   request-failed  `requestfailed` (DNS, TLS, offline, a blocked request, …)
 *   http-error      a response with status >= 400, 4xx and 5xx alike
 *   third-party     any request to a host other than the app's own
 *   gpu-error       window.__gpuErrors (uncaptured / scoped / lost, counted)
 *
 * A 5xx on a GET is retried ONCE out of band; if the retry answers < 400 the
 * event is `transient-5xx`: listed in the report with both statuses, not fatal.
 * Anything else that is not allowlisted fails the flow.
 *
 * Pure parts (`loadAllowlist`, `classify`, `isThirdParty`) have no Playwright
 * dependency: scripts/tests/smoke-collector.test.mjs runs them under node:test.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWLIST_PATH = join(dirname(fileURLToPath(import.meta.url)), 'allowlist.json');

/** @typedef {'console-error'|'page-error'|'request-failed'|'http-error'|'third-party'|'gpu-error'} FatalKind */
/** @typedef {FatalKind|'console-warning'|'transient-5xx'} EventKind */
/**
 * @typedef {object} SmokeEvent
 * @property {EventKind} kind
 * @property {string} text      message, or `<status> <method> <url>`
 * @property {string} [url]
 * @property {number} [status]
 * @property {number} [retryStatus]  transient-5xx: what the retry answered
 * @property {string} [allowed]      the allowlist entry's reason, when allowlisted
 * @property {string} [page]         which page / tab produced it
 */
/** @typedef {{ kind: FatalKind, match: RegExp, flows: string[] | null, reason: string, source: string }} AllowEntry */

const FATAL = new Set(['console-error', 'page-error', 'request-failed', 'http-error', 'third-party', 'gpu-error']);

/**
 * Parse + validate the allowlist. An entry without a reason, a known kind or a
 * valid regex is an error: the file is the audit trail.
 * @param {string} [path]
 * @returns {AllowEntry[]}
 */
export function loadAllowlist(path = ALLOWLIST_PATH) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return parseAllowlist(raw, path);
}

/** @returns {AllowEntry[]} */
export function parseAllowlist(/** @type {any} */ raw, source = 'allowlist') {
  const list = Array.isArray(raw?.entries) ? raw.entries : null;
  if (!list) throw new Error(`${source}: "entries" must be an array`);
  return list.map((/** @type {any} */ e, /** @type {number} */ i) => {
    const where = `${source} entry #${i}`;
    if (!FATAL.has(e?.kind)) throw new Error(`${where}: kind must be one of ${[...FATAL].join(', ')}`);
    if (typeof e.reason !== 'string' || e.reason.trim().length < 20) throw new Error(`${where}: a "reason" (a real sentence) is required`);
    if (typeof e.match !== 'string' || !e.match) throw new Error(`${where}: "match" (a regex source) is required`);
    if (e.flows !== undefined && !(Array.isArray(e.flows) && e.flows.every((/** @type {unknown} */ f) => typeof f === 'string'))) {
      throw new Error(`${where}: "flows" must be an array of flow ids`);
    }
    let match;
    try { match = new RegExp(e.match); } catch (err) { throw new Error(`${where}: bad regex ${e.match}: ${err}`); }
    return { kind: e.kind, match, flows: e.flows ?? null, reason: e.reason.trim(), source: where };
  });
}

/**
 * The allowlist reason for `event` inside `flow`, or null (= it fails the flow).
 * @param {SmokeEvent} event
 * @param {string} flow
 * @param {AllowEntry[]} allowlist
 * @returns {string | null}
 */
export function classify(event, flow, allowlist) {
  if (!FATAL.has(event.kind)) return null;
  for (const e of allowlist) {
    if (e.kind !== event.kind) continue;
    if (e.flows && !e.flows.includes(flow)) continue;
    if (e.match.test(event.text)) return e.reason;
  }
  return null;
}

/**
 * True for a request that leaves the app's origin. `data:`, `blob:`, `about:`
 * and `chrome-extension:` never touch the network.
 * @param {string} url
 * @param {string} appHost  `host` (with port) of the page under test
 */
export function isThirdParty(url, appHost) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!/^(https?|wss?):$/.test(u.protocol)) return false;
  return u.host !== appHost;
}

/**
 * @param {SmokeEvent[]} events
 * @returns {{ fatal: SmokeEvent[], allowlisted: SmokeEvent[], transient: SmokeEvent[], warnings: SmokeEvent[] }}
 */
export function partition(events) {
  return {
    fatal: events.filter((e) => FATAL.has(e.kind) && !e.allowed),
    allowlisted: events.filter((e) => FATAL.has(e.kind) && e.allowed),
    transient: events.filter((e) => e.kind === 'transient-5xx'),
    warnings: events.filter((e) => e.kind === 'console-warning')
  };
}

/** One line per fatal event, for an assertion message. */
export function describeEvents(/** @type {SmokeEvent[]} */ events) {
  return events.map((e) => `[${e.kind}${e.page ? ` @${e.page}` : ''}] ${e.text}`);
}

export class Collector {
  /**
   * @param {{ flow: string, appHost: string, allowlist: AllowEntry[], retry5xx?: boolean, retryStatus?: (url: string) => Promise<number> }} opts
   *   retryStatus: replaces the out-of-band GET (the self-test uses it to model a 5xx that persists)
   */
  constructor({ flow, appHost, allowlist, retry5xx = true, retryStatus }) {
    this.retryStatus = retryStatus;
    this.flow = flow;
    this.appHost = appHost;
    this.allowlist = allowlist;
    this.retry5xx = retry5xx;
    /** @type {SmokeEvent[]} */
    this.events = [];
    /** @type {Promise<void>[]} */
    this.pending = [];
    /** @type {Map<import('@playwright/test').Page, string>} */
    this.pages = new Map();
    /** Last window.__gpuErrors read per page label. */
    /** @type {Record<string, { uncaptured: number, scoped: number, lost: number, messages: string[] } | null>} */
    this.gpu = {};
  }

  /** @param {Omit<SmokeEvent, 'allowed'>} event */
  add(event) {
    /** @type {SmokeEvent} */
    const full = { ...event };
    const reason = classify(full, this.flow, this.allowlist);
    if (reason) full.allowed = reason;
    this.events.push(full);
  }

  /**
   * Start listening on a page. `label` says which tab it is in the report.
   * @param {import('@playwright/test').Page} page
   * @param {string} [label]
   */
  watch(page, label = `page${this.pages.size + 1}`) {
    this.pages.set(page, label);
    page.on('console', (msg) => {
      const type = msg.type();
      if (type !== 'error' && type !== 'warning') return;
      const url = msg.location()?.url || undefined;
      // The browser logs "Failed to load resource: …" for every failed fetch it
      // already reports as http-error / request-failed; counting it twice only
      // makes the report longer. The resource's own event carries the URL.
      if (type === 'error' && /^Failed to load resource/.test(msg.text()) && url) return;
      this.add({ kind: type === 'error' ? 'console-error' : 'console-warning', text: msg.text(), url, page: label });
    });
    page.on('pageerror', (err) => this.add({ kind: 'page-error', text: err.stack?.split('\n').slice(0, 2).join(' ') || err.message, page: label }));
    page.on('requestfailed', (req) => {
      this.add({ kind: 'request-failed', text: `${req.method()} ${req.url()} — ${req.failure()?.errorText ?? 'failed'}`, url: req.url(), page: label });
    });
    page.on('request', (req) => {
      if (isThirdParty(req.url(), this.appHost)) {
        this.add({ kind: 'third-party', text: `${req.method()} ${req.url()}`, url: req.url(), page: label });
      }
    });
    page.on('response', (res) => {
      const status = res.status();
      if (status < 400) return;
      const req = res.request();
      const text = `${status} ${req.method()} ${res.url()}`;
      if (status >= 500 && this.retry5xx && req.method() === 'GET') {
        this.pending.push(this.retryOnce(page, res.url(), status, text, label));
        return;
      }
      this.add({ kind: 'http-error', text, url: res.url(), status, page: label });
    });
  }

  /** One out-of-band retry of a 5xx GET. Recovered → transient (reported, not fatal). */
  async retryOnce(/** @type {import('@playwright/test').Page} */ page, /** @type {string} */ url, /** @type {number} */ status, /** @type {string} */ text, /** @type {string} */ label) {
    let retryStatus = 0;
    try {
      retryStatus = this.retryStatus
        ? await this.retryStatus(url)
        : (await page.context().request.get(url, { failOnStatusCode: false, timeout: 30_000 })).status();
    } catch { /* stays 0 → fatal */ }
    if (retryStatus > 0 && retryStatus < 400) {
      this.events.push({ kind: 'transient-5xx', text: `${text} → retry ${retryStatus}`, url, status, retryStatus, page: label });
    } else {
      this.add({ kind: 'http-error', text: `${text} (retry: ${retryStatus || 'no answer'})`, url, status, retryStatus, page: label });
    }
  }

  /**
   * Read window.__gpuErrors from one page (WebGPU only; WebGL2 has none) and
   * turn a non-zero count into a gpu-error. Safe to call more than once: only
   * counts that grew since the last read are added.
   * @param {import('@playwright/test').Page} page
   */
  async readGpuErrors(page) {
    const label = this.pages.get(page) ?? 'page';
    /** @type {{ uncaptured: number, scoped: number, lost: number, messages: string[] } | null} */
    let snap = null;
    try {
      snap = await page.evaluate(() => {
        const e = /** @type {any} */ (window).__gpuErrors;
        return e ? { uncaptured: e.uncaptured | 0, scoped: e.scoped | 0, lost: e.lost | 0, messages: [...(e.messages ?? [])].map(String) } : null;
      });
    } catch { return null; }
    const before = this.gpu[label];
    this.gpu[label] = snap;
    if (!snap) return null;
    const grew = snap.uncaptured + snap.scoped + snap.lost > (before ? before.uncaptured + before.scoped + before.lost : 0);
    if (grew) {
      this.add({
        kind: 'gpu-error',
        text: `uncaptured ${snap.uncaptured}, scoped ${snap.scoped}, lost ${snap.lost}${snap.messages.length ? ` — ${snap.messages.at(-1)}` : ''}`,
        page: label
      });
    }
    return snap;
  }

  /** Wait for retries in flight, then read __gpuErrors on every page still open. */
  async settle() {
    for (const page of this.pages.keys()) if (!page.isClosed()) await this.readGpuErrors(page);
    await Promise.all(this.pending);
    this.pending = [];
  }

  get result() { return partition(this.events); }
}
