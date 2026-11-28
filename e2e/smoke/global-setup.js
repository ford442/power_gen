// @ts-check
/**
 * Before any flow: read the deployed build's own stamp (version.json) and write
 * <out>/meta.json, which `npm run release:report` turns into the report header.
 * The SHA CHECK itself is a flow (identity.smoke.js), so it shows up in the
 * report; this only records what was found, and refuses a missing SMOKE_URL.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

export default async function globalSetup() {
  const url = process.env.SMOKE_URL;
  if (!url) throw new Error('SMOKE_URL is not set — use `npm run test:smoke -- --url <deployed URL> --sha <sha>`');
  const base = url.endsWith('/') ? url : `${url}/`;
  const out = process.env.SMOKE_OUT ?? 'smoke-results';
  mkdirSync(out, { recursive: true });
  /** @type {unknown} */
  let version = null;
  let versionStatus = 0;
  try {
    const res = await fetch(`${base}version.json?t=${Date.now()}`, { cache: 'no-store' });
    versionStatus = res.status;
    if (res.ok) version = await res.json();
  } catch (err) {
    version = { error: String(err) };
  }
  const require = createRequire(import.meta.url);
  writeFileSync(join(out, 'meta.json'), `${JSON.stringify({
    url: base,
    expectedSha: process.env.SMOKE_SHA ?? '',
    startedAt: new Date().toISOString(),
    version,
    versionStatus,
    playwright: require('@playwright/test/package.json').version,
    realGpu: process.env.SMOKE_REAL_GPU === '1',
    inject: process.env.SMOKE_INJECT ?? null,
    node: process.version,
    ci: process.env.GITHUB_RUN_ID
      ? { runId: process.env.GITHUB_RUN_ID, repo: process.env.GITHUB_REPOSITORY, server: process.env.GITHUB_SERVER_URL }
      : null
  }, null, 2)}\n`);
}
