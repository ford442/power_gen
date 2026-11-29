// Production promotion gate (#279): a commit not already live needs a green
// release-smoke/preview status for that same commit.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promotionGate, SMOKE_CONTEXT } from '../lib/promotion-gate.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const st = (state, context = SMOKE_CONTEXT) => ({ context, state });

describe('promotionGate', () => {
  it('lets the SHA that is already live through, smoke or not', () => {
    assert.equal(promotionGate({ productionSha: A, liveProductionSha: A, statuses: [] }).ok, true);
  });

  it('lets a new commit through when its smoke is green', () => {
    assert.equal(promotionGate({ productionSha: B, liveProductionSha: A, statuses: [st('success')] }).ok, true);
  });

  it('blocks a new commit with no smoke status, a pending one, or a red one', () => {
    for (const statuses of [[], [st('pending')], [st('failure')], [st('error')], [st('success', 'ci/other')]]) {
      const r = promotionGate({ productionSha: B, liveProductionSha: A, statuses });
      assert.equal(r.ok, false, JSON.stringify(statuses));
      assert.match(r.reason, /aaaaaaa → bbbbbbb/);
    }
  });

  it('uses the NEWEST smoke status: a red re-run after a green one blocks', () => {
    // GitHub lists newest first.
    assert.equal(promotionGate({ productionSha: B, liveProductionSha: A, statuses: [st('failure'), st('success')] }).ok, false);
    assert.equal(promotionGate({ productionSha: B, liveProductionSha: A, statuses: [st('success'), st('failure')] }).ok, true);
  });

  it('an unreadable live version is a promotion, so it is gated', () => {
    const r = promotionGate({ productionSha: B, liveProductionSha: null, statuses: [] });
    assert.equal(r.ok, false);
    assert.match(r.reason, /\(unknown\) → bbbbbbb/);
  });
});
