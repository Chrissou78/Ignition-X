// One pass's eth_getLogs, fetched up front in as few requests as possible.
//
// Why: the RPC limiter (rpcTransport.ts) starts eth_getLogs at most one per RPC_LOGS_INTERVAL_MS (2 s on the
// public Robinhood RPC, which 429s anything faster). A pass used to make ~15 of them, one per section, so
// each pass spent 30-40 s queueing and the live lag sat at 1-1.5 minutes. eth_getLogs takes a LIST of
// addresses, so every contract a pass watches can be read in one request without a topic filter, and each
// section then takes its own logs from that answer.
//
// How:
//   1. prefetch(from, to, sources): one eth_getLogs per source (an address list, chunked to CHUNK_SIZE, with
//      an optional topic filter), formatted exactly as viem's getLogs formats them.
//   2. getLogs(params): a drop-in for client.getLogs. Every requested address that a prefetched source covers
//      (the address is in it, the block range is inside it, and its topic filter is no narrower than the
//      request's) is answered from memory: filtered by address, block and the request's topics with the node's
//      own matching rules, then decoded by viem's parseEventLogs with the same abi/args/strict viem's getLogs
//      passes it. Every address NOT covered is fetched with a real client.getLogs (same params, only those
//      addresses): a pool launched earlier in this very range, a staking pool locked in it, a V2 launch made in
//      it. Without that fallback such an entity's logs in its first range would be silently missed.
//      The answer is sorted by (blockNumber, logIndex), the node's own order.
//   3. Anything the cache cannot reason about (no address, an empty address list, a block tag, a blockHash)
//      goes straight to client.getLogs, unchanged.
//
// Correctness never depends on the prefetched address list: a missing address costs one extra request, never
// a missing log. The cache lives for one pass only (one instance per indexChain call).

import {
  encodeEventTopics,
  formatLog,
  numberToHex,
  parseEventLogs,
  type AbiEvent,
  type Address,
  type Hex,
  type Log,
} from "viem";

/**
 * Addresses per prefetch request. Bounded by the Etherscan fallback, not the node: when the public RPC refuses a
 * request (403/429), etherscanRpc.ts answers it with ONE Etherscan call per address, paced 350 ms apart, all inside
 * the single JSON-RPC request viem waits 120 s for (rpcTransport's timeout). 50 addresses is ~18 s of paced calls,
 * far from the timeout even with pagination of a busy address and Etherscan's own rate-limit retries (200 was
 * ~70 s, too close). The node itself accepted every list tried (mainnet passes watch ~45 addresses today), so a
 * pass makes one request per source here until the watched list grows past 50.
 */
export const CHUNK_SIZE = 50;

type Topic = Hex | Hex[] | null;

/** Something to fetch up front: logs of these addresses in the pass's range, optionally under a topic filter. */
export type LogSource = {
  address: readonly Address[];
  /** eth_getLogs topic filter, e.g. from topicsOf(); omitted = every log of these addresses. */
  topics?: readonly Topic[];
  /**
   * A failing optional source is dropped (logged) instead of failing the prefetch: the requests it would have
   * answered then go to the node as before. Used for V2-only sources, so a V2 failure stays inside guardV2Pass.
   */
  optional?: boolean;
  label?: string;
};

/** What the cache needs from a viem PublicClient. */
export type LogCacheClient = {
  getLogs: (args: any) => Promise<any[]>;
  request: (args: any) => Promise<any>;
};

type Entry = { addresses: Set<string>; topics: Topic[]; from: bigint; to: bigint; logs: Log[]; label?: string };

export type LogCacheStats = {
  /** eth_getLogs requests made by prefetch(). */
  prefetchRequests: number;
  /** getLogs calls answered entirely from memory. */
  served: number;
  /** getLogs calls that needed a real request (some or all addresses not covered, or not cacheable). */
  direct: number;
  /** Optional sources dropped after a failed request. */
  droppedSources: number;
};

const lower = (s: string) => s.toLowerCase();

/** The topic filter viem's getLogs sends for these params (copied from viem/actions/public/getLogs.ts). */
export function topicsOf(params: { event?: AbiEvent; events?: readonly AbiEvent[]; args?: unknown }): Topic[] {
  const events = params.events ?? (params.event ? [params.event] : undefined);
  if (!events) return [];
  const encoded = (events as AbiEvent[]).flatMap((event) =>
    encodeEventTopics({ abi: [event], eventName: event.name, args: params.events ? undefined : params.args } as any),
  );
  return params.event ? (encoded as Topic[]) : [encoded as Hex[]];
}

const isWildcard = (t: Topic | undefined) => t == null || (Array.isArray(t) && t.length === 0);
const valuesOf = (t: Hex | Hex[]) => (Array.isArray(t) ? t : [t]).map(lower);

/**
 * The node's topic matching (go-ethereum's filterLogs, which Nitro runs): a filter longer than the log's topic
 * list never matches, even when its extra positions are wildcards; null or [] matches anything; a list is an OR.
 */
export function topicsMatch(filter: readonly Topic[], logTopics: readonly (Hex | string)[]): boolean {
  if (filter.length > logTopics.length) return false;
  return filter.every((want, i) => {
    if (isWildcard(want)) return true;
    const got = lower(String(logTopics[i]));
    return valuesOf(want as Hex | Hex[]).includes(got);
  });
}

/** True when every log matching `narrow` also matches `wide`, so a source fetched under `wide` can answer `narrow`. */
export function topicsSubsume(wide: readonly Topic[], narrow: readonly Topic[]): boolean {
  // A longer filter also demands that many topics; the request's own length must demand at least as many.
  if (wide.length > narrow.length) return false;
  return wide.every((w, i) => {
    if (isWildcard(w)) return true;
    const n = narrow[i];
    if (isWildcard(n)) return false;
    const allowed = new Set(valuesOf(w as Hex | Hex[]));
    return valuesOf(n as Hex | Hex[]).every((v) => allowed.has(v));
  });
}

const byChainOrder = (x: Log, y: Log) =>
  x.blockNumber! < y.blockNumber! ? -1 : x.blockNumber! > y.blockNumber! ? 1 : (x.logIndex ?? 0) - (y.logIndex ?? 0);

const chunk = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export function createLogCache(client: LogCacheClient, opts: { chunkSize?: number; log?: (msg: string) => void } = {}) {
  const chunkSize = opts.chunkSize ?? CHUNK_SIZE;
  const log = opts.log ?? ((m: string) => console.warn(m));
  const entries: Entry[] = [];
  const stats: LogCacheStats = { prefetchRequests: 0, served: 0, direct: 0, droppedSources: 0 };

  /** Fetch every source over [fromBlock, toBlock]. Rejects (failing the pass) if a non-optional source fails. */
  async function prefetch(fromBlock: bigint, toBlock: bigint, sources: LogSource[]): Promise<void> {
    for (const source of sources) {
      const addresses = [...new Set(source.address.map(lower))];
      if (addresses.length === 0) continue;
      const topics = [...(source.topics ?? [])];
      for (const part of chunk(addresses, chunkSize)) {
        try {
          stats.prefetchRequests++;
          // Exactly the request viem's getLogs sends (a no-topic source sends `topics: []`, as getLogs does).
          const raw: any[] = await client.request({
            method: "eth_getLogs",
            params: [{ address: part, topics, fromBlock: numberToHex(fromBlock), toBlock: numberToHex(toBlock) }],
          });
          entries.push({
            addresses: new Set(part),
            topics,
            from: fromBlock,
            to: toBlock,
            logs: raw.map((l) => formatLog(l) as Log),
            label: source.label,
          });
        } catch (err) {
          if (!source.optional) throw err;
          stats.droppedSources++;
          log(`[logCache] optional prefetch ${source.label ?? ""} failed, its logs will be fetched directly: ${(err as any)?.shortMessage ?? (err as Error)?.message ?? err}`);
          break;
        }
      }
    }
  }

  /** client.getLogs, answered from the prefetched logs where they cover the request. */
  async function getLogs(params: any): Promise<any[]> {
    const { address, fromBlock, toBlock, blockHash } = params ?? {};
    const requested: Address[] = address == null ? [] : Array.isArray(address) ? address : [address];
    if (blockHash || requested.length === 0 || typeof fromBlock !== "bigint" || typeof toBlock !== "bigint") {
      stats.direct++;
      return client.getLogs(params);
    }
    const topics = topicsOf(params);

    // Each requested address goes to the first source that covers it, or to the node.
    const fromEntry = new Map<Entry, Set<string>>();
    const uncovered: Address[] = [];
    for (const a of requested) {
      const key = lower(a);
      const e = entries.find((x) => x.addresses.has(key) && x.from <= fromBlock && toBlock <= x.to && topicsSubsume(x.topics, topics));
      if (!e) {
        uncovered.push(a);
        continue;
      }
      if (!fromEntry.has(e)) fromEntry.set(e, new Set());
      fromEntry.get(e)!.add(key);
    }
    if (fromEntry.size === 0) {
      stats.direct++;
      return client.getLogs(params);
    }

    const raw: Log[] = [];
    for (const [e, wanted] of fromEntry) {
      for (const l of e.logs) {
        if (!wanted.has(lower(l.address))) continue;
        if (l.blockNumber == null || l.blockNumber < fromBlock || l.blockNumber > toBlock) continue;
        if (!topicsMatch(topics, l.topics)) continue;
        raw.push({ ...l, topics: [...l.topics] as any });
      }
    }
    raw.sort(byChainOrder);

    const events = params.events ?? (params.event ? [params.event] : undefined);
    // viem's getLogs: formatted logs as they are without events, else parseEventLogs with the same arguments.
    let out: any[] = events ? parseEventLogs({ abi: events, args: params.args, logs: raw, strict: params.strict ?? false } as any) : raw;

    if (uncovered.length > 0) {
      stats.direct++;
      out = [...out, ...(await client.getLogs({ ...params, address: uncovered }))].sort(byChainOrder);
    } else {
      stats.served++;
    }
    return out;
  }

  return { prefetch, getLogs, stats };
}

export type LogCache = ReturnType<typeof createLogCache>;
