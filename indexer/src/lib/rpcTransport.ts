// One request limiter for every RPC call this process makes.
//
// The indexer runs on the public Robinhood RPC, which sits behind Cloudflare.
// Bursts (a restart, a catch-up pass, the fee claimer reading every launch)
// get the server's IP challenged with a 403 "Just a moment..." page, and every
// further request keeps the challenge alive. So all clients share one queue:
//
// - requests START at most one per RPC_MIN_INTERVAL_MS (default 500 ms, 2/s);
// - eth_getLogs, which the public RPC limits on its own (a pass's ~10 log
//   queries 250 ms apart get 429 "Too Many Requests", the same queries 2 s
//   apart pass), start at most one per RPC_LOGS_INTERVAL_MS (default 2 s);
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
  /** Minimum gap between two eth_getLogs starts (0 = no extra spacing). */
  logsIntervalMs?: number;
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
  let nextLogsSlot = 0; // earliest start time for the next eth_getLogs
  let pausedUntil = 0; // nothing is sent before this

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const checkPause = () => {
    const left = pausedUntil - Date.now();
    if (left > 0) throw new RpcPausedError(Math.ceil(left / 1000));
  };

  async function takeSlot(isLogs: boolean) {
    checkPause();
    const now = Date.now();
    const at = Math.max(now, nextSlot, isLogs ? nextLogsSlot : 0);
    nextSlot = at + opts.minIntervalMs;
    if (isLogs) nextLogsSlot = at + (opts.logsIntervalMs ?? 0);
    if (at > now) await sleep(at - now);
    // A refusal may have started a pause while this request was queued.
    checkPause();
  }

  return (async (input: any, init?: any) => {
    await takeSlot(rpcMethods(init?.body).includes("eth_getLogs"));
    const res = await doFetch(input, init);
    if (res.status === 403 || res.status === 429) {
      // The RPC's own wait when it gives one, else the configured cooldown.
      const pauseMs = retryAfterMs(res.headers.get("retry-after")) ?? opts.cooldownMs;
      const until = Date.now() + pauseMs;
      if (until > pausedUntil) {
        pausedUntil = until;
        log(
          `[rpc] ${res.status} from the RPC on ${rpcMethods(init?.body)}; pausing all RPC requests for ${Math.round(pauseMs / 1000)}s | ` +
            `${refusalHeaders(res.headers)} | body: ${await bodySnippet(res)}`,
        );
      }
    }
    return res;
  }) as Fetch;
}

/** Retry-After in ms (seconds or an HTTP date), bounded to 1 s – 1 h; null when absent or unreadable. */
export function retryAfterMs(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const secs = Number(value);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(value) - now;
  if (!Number.isFinite(ms)) return null;
  return Math.min(3_600_000, Math.max(1000, ms));
}

/** "eth_getLogs" or "batch[eth_call×3]" from a JSON-RPC request body; never the params. */
export function rpcMethods(body: unknown): string {
  try {
    const parsed = JSON.parse(String(body));
    if (!Array.isArray(parsed)) return String(parsed?.method ?? "?");
    const counts = new Map<string, number>();
    for (const r of parsed) counts.set(r?.method ?? "?", (counts.get(r?.method ?? "?") ?? 0) + 1);
    return `batch[${[...counts].map(([m, n]) => `${m}×${n}`).join(" ")}]`;
  } catch {
    return "?";
  }
}

// The response headers that explain a refusal; nothing else (no cookies).
const REFUSAL_HEADERS = /^(retry-after|x-ratelimit-.*|ratelimit.*|server|cf-ray|cf-mitigated|content-type)$/i;

function refusalHeaders(headers: Headers): string {
  const parts: string[] = [];
  headers.forEach((v, k) => {
    if (REFUSAL_HEADERS.test(k)) parts.push(`${k}=${v}`);
  });
  return parts.join(" ") || "no headers";
}

async function bodySnippet(res: Response): Promise<string> {
  try {
    return (await res.clone().text()).replace(/\s+/g, " ").slice(0, 200);
  } catch {
    return "(unreadable)";
  }
}

const envMs = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
};

const limitedFetch = createLimitedFetch({
  minIntervalMs: envMs("RPC_MIN_INTERVAL_MS", 500),
  logsIntervalMs: envMs("RPC_LOGS_INTERVAL_MS", 2000),
  cooldownMs: envMs("RPC_COOLDOWN_MS", 120_000),
});

export function rpcTransport(url: string) {
  // 30 s timeout (viem's default is 10 s): the time a call waits for its slot counts toward it.
  return http(url, { fetchFn: limitedFetch, retryCount: 1, retryDelay: 2000, timeout: 30_000 });
}
