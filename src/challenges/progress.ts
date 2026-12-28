/**
 * Which challenges this browser has solved, as the `challengesDone` list:
 * `id`, or `id=best` where the challenge keeps a score. Pure — the panel reads
 * and writes it through `labConfig()` / `persistLabConfig`.
 */
import { isBetterScore, type ChallengeDef } from './define';

/** Solved id → best score (null when the challenge keeps none). Junk entries are dropped. */
export function parseProgress(list: readonly string[]): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const entry of list) {
    const [id, best] = entry.split('=');
    if (!id) continue;
    const n = best === undefined || best === '' ? Number.NaN : Number(best);
    out.set(id, Number.isFinite(n) ? n : null);
  }
  return out;
}

/** The list after solving `def` with `score`; a worse score keeps the old best. */
export function withCompletion(list: readonly string[], def: ChallengeDef, score: number | null): string[] {
  const done = parseProgress(list);
  const best = done.get(def.id) ?? null;
  const next = score !== null && isBetterScore(def, score, best) ? Number(score.toPrecision(7)) : best;
  done.set(def.id, next);
  return [...done].map(([id, b]) => (b === null ? id : `${id}=${b}`));
}
