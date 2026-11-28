import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveBuildStamp } from '../vite-plugin-build-stamp.mjs';
import { buildPrecacheList, isPrecacheable } from '../vite-plugin-precache.mjs';

describe('build stamp (#278)', () => {
  it('prefers BUILD_SHA, then GITHUB_SHA; CI builds are never dirty', () => {
    const sha = 'a'.repeat(40);
    const s = resolveBuildStamp(process.cwd(), { BUILD_SHA: sha, GITHUB_SHA: 'b'.repeat(40) });
    assert.equal(s.sha, sha);
    assert.equal(s.shortSha, 'aaaaaaa');
    assert.equal(s.dirty, false);
  });

  it('SOURCE_DATE_EPOCH fixes builtAt', () => {
    const s = resolveBuildStamp(process.cwd(), { BUILD_SHA: 'c', SOURCE_DATE_EPOCH: '1764288000' });
    assert.equal(s.builtAt, '2025-11-28T00:00:00.000Z');
  });

  it('falls back to git in a checkout', () => {
    const s = resolveBuildStamp(process.cwd(), {});
    assert.match(s.sha, /^[0-9a-f]{40}$|^unknown$/);
  });

  it('version.json stays out of the service-worker precache', () => {
    assert.equal(isPrecacheable('version.json'), false);
    assert.equal(isPrecacheable('assets/version.json.js'), true);
    const { urls } = buildPrecacheList([{ path: 'version.json', bytes: '{}' }, { path: 'index.html', bytes: '<html>' }]);
    assert.deepEqual(urls, ['index.html']);
  });
});
