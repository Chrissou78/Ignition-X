// One request limiter for every RPC call this process makes.
//
// The indexer runs on the public Robinhood RPC, which sits behind Cloudflare.
// Bursts (a restart, a catch-up pass, the fee claimer reading every launch)
// get the server's IP challenged with a 403 "Just a moment..." page, and every
// further request keeps the challenge alive. So all clients share one queue:
//
// - requests START at most one per RPC_MIN_INTERVAL_MS (default 250 ms, 4/s);
// - a 403 or 429 pauses ALL requests for RPC_COOLDOWN_MS (default 2 min);
// - viem retries a failed call once, not three times.
//
// Use rpcTransport(url) wherever a viem client is created in the indexer.

import { http } from "viem";

type Fetch = typeof fetch;

export type LimiterOptions = {
  minIntervalMs: number;
  cooldownMs: number;
  fetch?: Fetch;
  log?: (msg: string) => void;
};

export function createLimitedFetch(opts: LimiterOptions): Fetch {
  const doFetch = opts.fetch ?? fetch;
  const log = opts.log ?? ((m: string) => console.warn(m));
  let nextSlot = 0; // earliest start time for the next request
  let pausedUntil = 0; // no request starts before this

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function takeSlot() {
    for (;;) {
      const now = Date.now();
      const at = Math.max(now, nextSlot, pausedUntil);
      nextSlot = at + opts.minIntervalMs;
      if (at > now) await sleep(at - now);
      // A refusal may have started a pause while this request was queued.
      if (Date.now() >= pausedUntil) return;
    }
  }

  return (async (input: any, init?: any) => {
    await takeSlot();
    const res = await doFetch(input, init);
    if (res.status === 403 || res.status === 429) {
      const until = Date.now() + opts.cooldownMs;
      if (until > pausedUntil) {
        pausedUntil = until;
        log(`[rpc] ${res.status} from the RPC; pausing all RPC requests for ${Math.round(opts.cooldownMs / 1000)}s`);
      }
    }
    return res;
  }) as Fetch;
}

const envMs = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};

const limitedFetch = createLimitedFetch({
  minIntervalMs: envMs("RPC_MIN_INTERVAL_MS", 250),
  cooldownMs: envMs("RPC_COOLDOWN_MS", 120_000),
});

export function rpcTransport(url: string) {
  return http(url, { fetchFn: limitedFetch, retryCount: 1, retryDelay: 2000 });
}
