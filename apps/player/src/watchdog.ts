/**
 * Last resort for a TV stuck in a state nobody foresaw: reloads the player when it has had ads to play but showed the
 * waiting screen for too long, or showed no ad to the end for too long (YouTube mode excepted: its videos are long).
 * It only reloads when the server answers, so a TV without internet keeps playing what it has instead of landing on
 * a browser error page. Time with the page hidden does not count (the browser pauses videos there), and reloads that
 * did not help are spaced out: a file that will never play must not reload the TV every few minutes.
 */
export interface WatchdogDeps {
  now(): number;
  /** The last manifest has ads to play. */
  hasAds(): boolean;
  /** The TV plays YouTube between ad breaks (long stretches without ads are normal). */
  programOn(): boolean;
  /** True when the server answers (a reload would load the player again). */
  reachable(): Promise<boolean>;
  /** Reloads the player; `reason` goes to the panel's diagnostics. */
  reload(reason: string): void;
  /** The page is hidden (covered or minimized window). */
  hidden?(): boolean;
  /** Watchdog reloads in a row with no ad played since (kept across reloads by the caller). */
  reloads?(): number;
  waitingMs?: number;
  silentMs?: number;
}

const MAX_WAIT_MS = 30 * 60_000;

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
      if (deps.hidden?.()) {
        // Nothing plays while hidden: start counting again from here.
        if (waitingSince !== null) waitingSince = now;
        lastPlayed = now;
        return;
      }
      // Each reload that did not help doubles the wait, up to half an hour.
      const factor = 2 ** Math.min(deps.reloads?.() ?? 0, 10);
      const waited = waitingSince === null ? 0 : now - waitingSince;
      const silent = deps.programOn() ? 0 : now - lastPlayed;
      const reason =
        waitingSince !== null && waited >= Math.min(waitingMs * factor, Math.max(waitingMs, MAX_WAIT_MS))
          ? `waiting ${Math.round(waited / 1000)}s`
          : silent >= Math.min(silentMs * factor, Math.max(silentMs, MAX_WAIT_MS))
            ? `no ad for ${Math.round(silent / 1000)}s`
            : null;
      if (!reason) return;
      checking = true;
      try {
        if (await deps.reachable()) deps.reload(reason);
      } finally {
        checking = false;
      }
    },
  };
}
