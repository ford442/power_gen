/**
 * promotion-gate.mjs — what may move to PRODUCTION (#279).
 *
 * A commit reaches /power_gen/ only after the release smoke
 * (`npm run test:smoke`, .github/workflows/static.yml → `smoke`) went green
 * against that same commit on the preview URL. The smoke posts the commit
 * status `release-smoke/preview` on the SHA; scripts/release-resolve.mjs asks
 * this function before the production build starts.
 *
 * Not gated: the SHA production already serves. Every run of the deploy
 * workflow rebuilds production, and a commit that is live needs no new proof.
 */

export const SMOKE_CONTEXT = 'release-smoke/preview';

/**
 * @param {{ productionSha: string, liveProductionSha: string | null, statuses: { context: string, state: string }[] }} input
 *   statuses: the commit's statuses, newest first (GitHub's order)
 * @returns {{ ok: boolean, reason: string }}
 */
export function promotionGate({ productionSha, liveProductionSha, statuses }) {
  if (liveProductionSha && liveProductionSha === productionSha) {
    return { ok: true, reason: 'already live on production — nothing is being promoted' };
  }
  const latest = statuses.find((s) => s.context === SMOKE_CONTEXT);
  if (latest?.state === 'success') {
    return { ok: true, reason: `${SMOKE_CONTEXT} is green for this commit` };
  }
  const seen = latest ? `its latest ${SMOKE_CONTEXT} status is "${latest.state}"` : `it has no ${SMOKE_CONTEXT} status`;
  return {
    ok: false,
    reason: `production would move ${liveProductionSha ? liveProductionSha.slice(0, 7) : '(unknown)'} → ${productionSha.slice(0, 7)}, but ${seen}. ` +
      'Deploy the commit to preview first (a push to main does) and let the smoke pass; a red smoke blocks promotion.'
  };
}
