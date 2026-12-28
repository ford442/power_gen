/** The shipped challenges, in the order the panel lists them. Lazy chunk. */
import { validateChallenge, type ChallengeDef } from './define';
import sledCurrentLimit from './sled-current-limit.challenge.json';
import transformer12v from './transformer-12v.challenge.json';
import scooterLoopCharge from './scooter-loop-charge.challenge.json';
import dropTubeHalfMetre from './drop-tube-half-metre.challenge.json';
import pulseCoilThrow from './pulse-coil-throw.challenge.json';
import peltierColdBudget from './peltier-cold-budget.challenge.json';

export const CHALLENGES: readonly ChallengeDef[] = [
  sledCurrentLimit,
  transformer12v,
  scooterLoopCharge,
  dropTubeHalfMetre,
  pulseCoilThrow,
  peltierColdBudget
].map(validateChallenge);

export function findChallenge(id: string): ChallengeDef | null {
  return CHALLENGES.find((c) => c.id === id) ?? null;
}
