// One request limiter for every RPC call this process makes.
//
// The indexer runs on the public Robinhood RPC, which sits behind Cloudflare.
// Bursts (a restart, a catch-up pass, the fee claimer reading every launch)
// get the server's IP challenged with a 403 "Just a moment..." page, and every
// further request keeps the challenge alive. So all clients share one queue:
//
// - requests START at most one per RPC_MIN_INTERVAL_MS (default 500 ms, 2/s);
// - a 403 or 429 pauses ALL requests for RPC_COOLDOWN_MS (default 2 min).
//   During the pause requests fail at once without touching the network
//   (RpcPausedError), so a pass ends quickly and backs off rather than
//   queueing past viem's timeout;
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

/** Thrown instead of sending a request while the limiter is paused after a 403/429. */
export class RpcPausedError extends Error {
  readonly status = 429; // read by pollBackoff's isRpcRefusal, so the pass backs off as refused
  constructor(secondsLeft: number) {
    super(`RPC paused after a 403/429 (rate limit), ${secondsLeft}s left`);
    this.name = "RpcPausedError";
  }
}

export function createLimitedFetch(opts: LimiterOptions): Fetch {
  const doFetch = opts.fetch ?? fetch;
  const log = opts.log ?? ((m: string) => console.warn(m));
  let nextSlot = 0; // earliest start time for the next request
  let pausedUntil = 0; // nothing is sent before this

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const checkPause = () => {
    const left = pausedUntil - Date.now();
    if (left > 0) throw new RpcPausedError(Math.ceil(left / 1000));
  };

  async function takeSlot() {
    checkPause();
    const now = Date.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + opts.minIntervalMs;
    if (at > now) await sleep(at - now);
    // A refusal may have started a pause while this request was queued.
    checkPause();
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
  minIntervalMs: envMs("RPC_MIN_INTERVAL_MS", 500),
  cooldownMs: envMs("RPC_COOLDOWN_MS", 120_000),
});

export function rpcTransport(url: string) {
  return http(url, { fetchFn: limitedFetch, retryCount: 1, retryDelay: 2000 });
}
