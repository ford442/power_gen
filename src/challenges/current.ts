/** Which challenge the panel is showing — what a share link captures. No imports: lab-url reads it. */
let openId: string | null = null;

export function currentChallengeId(): string | null {
  return openId;
}

export function setCurrentChallenge(id: string | null): void {
  openId = id;
}
