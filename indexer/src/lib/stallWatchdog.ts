// Exits the process when a chain has not advanced for too long, so pm2 starts a fresh one. A pass that awaits a
// request that never settles freezes the main loop with no further log line (2026-10-27: ten hours stuck at block
// 99324106 after a run of 429s; a manual restart caught up at once). Restarting is safe: the checkpoint lives in the
// chains table and the next process resumes from it.

/** The chains whose last progress is older than `limitMs`. */
export function stalledChains(lastProgress: ReadonlyMap<string, number>, now: number, limitMs: number): string[] {
  return [...lastProgress].filter(([, at]) => now - at > limitMs).map(([slug]) => slug);
}

export function startStallWatchdog(
  lastProgress: ReadonlyMap<string, number>,
  limitMs: number,
  checkEveryMs = 60_000,
  exit: (code: number) => void = (c) => process.exit(c),
): NodeJS.Timeout {
  const t = setInterval(() => {
    const stalled = stalledChains(lastProgress, Date.now(), limitMs);
    if (stalled.length === 0) return;
    console.error(
      `[watchdog] no progress for over ${Math.round(limitMs / 60_000)} min on ${stalled.join(", ")}; exiting so pm2 restarts the indexer`,
    );
    exit(1);
  }, checkEveryMs);
  t.unref?.();
  return t;
}
