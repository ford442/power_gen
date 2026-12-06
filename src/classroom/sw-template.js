/**
 * Service worker — offline classroom boot (#224 §5, docs/CLASSROOM.md).
 *
 * This is a template: scripts/vite-plugin-precache.mjs replaces the three
 * placeholders below at build time and writes the result to `dist/sw.js`. It is
 * never imported by the app and never registered in dev.
 *
 * - Precached URLs are cache-first; everything else goes to the network as if
 *   there were no worker (nothing else is cached at runtime).
 * - A navigation inside the scope, with any `?query`, gets the cached
 *   `index.html` — `?renderer=webgl2` and friends boot offline too.
 * - Install (#281): the CORE shell — index.html and the entry's static import
 *   closure — is all-or-nothing, with a retry per file; if it cannot be
 *   fetched the install fails and the previous worker stays in charge. Every
 *   other precache URL (lazy chunks, WASM, GLBs) is best effort: one 503 on a
 *   .glb no longer fails the install, the file is simply fetched from the
 *   network when asked for, and cached then.
 * - No double downloads (#281): a content-hashed asset (`assets/name-HASH.ext`)
 *   cannot be stale, so it is requested with the default cache mode — the file
 *   the page just loaded comes from the HTTP cache. Names that keep their name
 *   across releases (index.html, GLBs, icons) are revalidated with `no-cache`
 *   (a 304 costs no body), not re-downloaded with `reload`.
 * - A new version installs and then **waits**. The page shows "Update
 *   available — reload"; only that click posts `skip-waiting`. No lesson is
 *   ever swapped out from under the class — and until then this tab keeps
 *   its own version's files, so an open tab survives a redeploy.
 * - Activation deletes this deployment's older caches (other apps on the same
 *   origin, and other deploy paths of this one, are left alone).
 */
const PRECACHE_VERSION = '__PRECACHE_VERSION__';
const PRECACHE_URLS = __PRECACHE_URLS__;
const PRECACHE_CORE = __PRECACHE_CORE__;

// sw.js sits at the deploy root (Pages /power_gen/, Contabo /powergen/, …).
const ROOT = new URL('./', self.location.href).href;
const CACHE_PREFIX = `seg-lab:${new URL(ROOT).pathname}:`;
const CACHE = CACHE_PREFIX + PRECACHE_VERSION;
const SHELL = new URL('index.html', ROOT).href;
const PRECACHED = new Set(PRECACHE_URLS.map((u) => new URL(u, ROOT).href));

/** `assets/name-HASH.ext` (directly under assets/): the name is the content, so the HTTP cache cannot hold a stale copy. */
const IMMUTABLE = /^assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;
const CORE = new Set(PRECACHE_CORE.map((u) => new URL(u, ROOT).href));
const OPTIONAL = PRECACHE_URLS.filter((u) => !CORE.has(new URL(u, ROOT).href));
const PARALLEL = 6;
const CORE_TRIES = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How a precache URL is requested: hashed → default cache mode; the rest → revalidate. */
function precacheRequest(url) {
  const href = new URL(url, ROOT).href;
  return new Request(href, IMMUTABLE.test(href.slice(ROOT.length)) ? {} : { cache: 'no-cache' });
}

/** fetch() that treats a non-2xx status as a failure and retries (a live 503 was seen once). */
async function fetchOk(request, tries) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(request.clone());
      if (res.ok) return res;
      last = new Error(`${res.status} ${request.url}`);
    } catch (err) {
      last = err;
    }
    if (i < tries - 1) await sleep(300 * (i + 1));
  }
  throw last;
}

/** Run `fn` over `items`, at most `n` at a time; never rejects (each outcome is in the result). */
async function pool(items, n, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      try { out.push({ item, ok: true, value: await fn(item) }); } catch (error) { out.push({ item, ok: false, error }); }
    }
  }));
  return out;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Core: every file or none. Nothing is written until all of them arrived.
      const urls = [...CORE];
      const responses = await Promise.all(urls.map((u) => fetchOk(precacheRequest(u), CORE_TRIES)));
      await Promise.all(urls.map((u, i) => cache.put(u, responses[i])));
    } catch (err) {
      // An install that fails leaves the old worker in charge; do not strand a half-built cache.
      await caches.delete(CACHE);
      throw err;
    }
    // Optional: whatever fails here is fetched from the network when it is asked for (and cached then).
    const results = await pool(OPTIONAL, PARALLEL, async (u) => {
      const res = await fetchOk(precacheRequest(u), 1);
      await cache.put(new URL(u, ROOT).href, res);
    });
    const missed = results.filter((r) => !r.ok).map((r) => r.item);
    if (missed.length) console.warn(`[sw] ${missed.length} optional file(s) not precached, will load on demand:`, missed);
  })());
  // Deliberately no skipWaiting() here — an update waits for the page's click.
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE)
      .map((key) => caches.delete(key)));
    // First install: adopt the open page, so the chunks it lazy-loads later
    // (recorder, workers) come from the same cached version. After an update
    // the page that asked is about to reload anyway.
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'skip-waiting') self.skipWaiting();
});

/** Cache key for a request, or null to leave it to the network. */
function precacheKey(request) {
  const url = new URL(request.url);
  url.hash = '';
  if (request.mode === 'navigate') {
    url.search = '';
    return url.href === ROOT || url.href === SHELL ? SHELL : null;
  }
  return PRECACHED.has(url.href) ? url.href : null;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' && request.method !== 'HEAD') return;
  const key = precacheKey(request);
  if (!key) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(key);
    if (!hit) {
      // Not there (an optional file that failed at install): the network answers, and a good answer is kept.
      const res = await fetch(request);
      if (res.ok && res.status === 200 && request.method === 'GET') event.waitUntil(cache.put(key, res.clone()).catch(() => undefined));
      return res;
    }
    // HEAD requests get the cached status and headers, without the body.
    return request.method === 'HEAD'
      ? new Response(null, { status: hit.status, statusText: hit.statusText, headers: hit.headers })
      : hit;
  })());
});
