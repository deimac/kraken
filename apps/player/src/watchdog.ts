/**
 * Last resort for a TV stuck in a state nobody foresaw: reloads the player when it has had ads to play but showed the
 * waiting screen for too long, or showed no ad to the end for too long (YouTube mode excepted: its videos are long).
 * It only reloads when the server answers, so a TV without internet keeps playing what it has instead of landing on
 * a browser error page.
 */
export interface WatchdogDeps {
  now(): number;
  /** The last manifest has ads to play. */
  hasAds(): boolean;
  /** The TV plays YouTube between ad breaks (long stretches without ads are normal). */
  programOn(): boolean;
  /** True when the server answers (a reload would load the player again). */
  reachable(): Promise<boolean>;
  reload(): void;
  waitingMs?: number;
  silentMs?: number;
}

export function createWatchdog(deps: WatchdogDeps) {
  const waitingMs = deps.waitingMs ?? 3 * 60_000;
  const silentMs = deps.silentMs ?? 10 * 60_000;
  let waitingSince: number | null = null;
  let lastPlayed = deps.now();
  let checking = false;

  return {
    waiting(on: boolean) {
      if (!on) waitingSince = null;
      else waitingSince ??= deps.now();
    },
    played() {
      lastPlayed = deps.now();
    },
    async check(): Promise<void> {
      if (checking || !deps.hasAds()) return;
      const now = deps.now();
      const stuckWaiting = waitingSince !== null && now - waitingSince >= waitingMs;
      const silent = !deps.programOn() && now - lastPlayed >= silentMs;
      if (!stuckWaiting && !silent) return;
      checking = true;
      try {
        if (await deps.reachable()) deps.reload();
      } finally {
        checking = false;
      }
    },
  };
}
