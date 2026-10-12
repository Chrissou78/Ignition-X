// Answers a JSON-RPC request from Etherscan's API (api.etherscan.io/v2, chain 4663 = robin.etherscan.io)
// instead of the node. The RPC limiter (rpcTransport.ts) uses it as a fallback when the public RPC refuses a
// request (403 Cloudflare challenge, 429), so a refusal no longer stops indexing.
//
// Not a full node: it covers what the indexer asks for. eth_getLogs goes through Etherscan's logs API, which
// takes ONE address per call and no OR-lists of topics, so each address is fetched (all its logs in the
// range, paginated) and the topic filter is applied here. Everything else goes through Etherscan's proxy
// module. Calls are paced for the free tier (ETHERSCAN_MIN_INTERVAL_MS, default 350 ms) and retried on
// Etherscan's own rate-limit answer. A request's abort signal (viem's timeout) is honoured between calls: once
// the caller has given up, no further Etherscan call is made for it, so it stops taking the shared pacing slots.

export class EtherscanUnsupported extends Error {}

type Fetch = typeof fetch;
type RpcLog = Record<string, unknown>;

export type EtherscanOptions = {
  apiKey: string;
  chainId: number;
  minIntervalMs?: number;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
};

const API = "https://api.etherscan.io/v2/api";
// Etherscan's logs API: at most 1,000 rows a page and page × offset ≤ 10,000.
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;
// Above this many topic combinations it is cheaper to fetch the address's logs once and filter locally.
const MAX_TOPIC_COMBOS = 8;

const hex = (v: unknown): string => {
  const s = String(v ?? "");
  if (s === "" || s === "0x") return "0x0";
  return s.startsWith("0x") ? s : "0x" + BigInt(s).toString(16);
};

export function createEtherscanRpc(opts: EtherscanOptions) {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const minInterval = opts.minIntervalMs ?? 350;
  let next = 0;

  async function call(params: Record<string, string>, signal?: AbortSignal | null): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      // Checked before taking a slot and again after waiting for it: an abandoned request takes no more calls.
      signal?.throwIfAborted();
      const wait = next - Date.now();
      next = Math.max(Date.now(), next) + minInterval;
      if (wait > 0) await sleep(wait);
      signal?.throwIfAborted();
      const qs = new URLSearchParams({ chainid: String(opts.chainId), ...params, apikey: opts.apiKey });
      const res = await doFetch(`${API}?${qs}`, signal ? { signal } : undefined);
      const json: any = await res.json();
      const text = typeof json?.result === "string" ? json.result : "";
      if (/rate limit/i.test(text) || /rate limit/i.test(json?.message ?? "")) {
        if (attempt >= 3) throw new Error(`Etherscan rate limit: ${text || json?.message}`);
        await sleep(1000 * (attempt + 1));
        continue;
      }
      return json;
    }
  }

  async function proxy(action: string, params: Record<string, string> = {}, signal?: AbortSignal | null): Promise<unknown> {
    const json = await call({ module: "proxy", action, ...params }, signal);
    if (json?.error) throw new Error(`Etherscan ${action}: ${json.error.message ?? JSON.stringify(json.error)}`);
    if (json?.status === "0") throw new Error(`Etherscan ${action}: ${json.result ?? json.message}`);
    return json.result;
  }

  async function logsFor(
    address: string,
    fromBlock: string,
    toBlock: string,
    topics: Record<string, string> = {},
    signal?: AbortSignal | null,
  ): Promise<RpcLog[]> {
    const out: RpcLog[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const json = await call({
        module: "logs", action: "getLogs", address, ...topics,
        fromBlock: String(BigInt(fromBlock)), toBlock: String(BigInt(toBlock)),
        page: String(page), offset: String(PAGE_SIZE),
      }, signal);
      if (json?.status !== "1") {
        if (/no records/i.test(json?.message ?? "") || (Array.isArray(json?.result) && json.result.length === 0)) break;
        throw new Error(`Etherscan getLogs: ${json?.result ?? json?.message}`);
      }
      const rows: any[] = json.result;
      for (const l of rows) {
        out.push({
          address: String(l.address).toLowerCase(),
          topics: l.topics,
          data: l.data,
          blockNumber: hex(l.blockNumber),
          blockHash: l.blockHash ?? null,
          transactionHash: l.transactionHash,
          transactionIndex: hex(l.transactionIndex),
          logIndex: hex(l.logIndex),
          removed: false,
        });
      }
      if (rows.length < PAGE_SIZE) return out;
    }
    // A full 10,000 rows: the range may hold more than Etherscan returns. Refuse so the indexer narrows it.
    if (out.length >= PAGE_SIZE * MAX_PAGES) throw new Error("Etherscan getLogs: more than 10,000 logs in the range");
    return out;
  }

  /** eth_getLogs filter semantics: each topic position is null (any), a value, or an OR-list of values. */
  function topicsMatch(filter: unknown[] | undefined, topics: string[]): boolean {
    if (!filter) return true;
    return filter.every((want, i) => {
      if (want == null) return true;
      const got = topics[i]?.toLowerCase();
      return Array.isArray(want) ? want.some((w) => String(w).toLowerCase() === got) : String(want).toLowerCase() === got;
    });
  }

  /**
   * The topic filter as Etherscan query params, one set per combination of OR-list values (Etherscan takes a
   * single value per topic, ANDed). Null when there is no filter or more than MAX_TOPIC_COMBOS combinations.
   */
  function topicCombos(filter: unknown[] | undefined): Record<string, string>[] | null {
    if (!filter || filter.every((t) => t == null)) return null;
    let combos: Record<string, string>[] = [{}];
    filter.forEach((want, i) => {
      if (want == null || i > 3) return;
      const values = (Array.isArray(want) ? want : [want]).map((v) => String(v).toLowerCase());
      combos = combos.flatMap((c) => values.map((v) => ({ ...c, [`topic${i}`]: v })));
    });
    if (combos.length > MAX_TOPIC_COMBOS) return null;
    // Every pair of topics present is ANDed.
    return combos.map((c) => {
      const keys = Object.keys(c).map((k) => Number(k.slice(5))).sort();
      const ops: Record<string, string> = {};
      for (let x = 0; x < keys.length; x++) for (let y = x + 1; y < keys.length; y++) ops[`topic${keys[x]}_${keys[y]}_opr`] = "and";
      return { ...c, ...ops };
    });
  }

  async function getLogs(filter: any, signal?: AbortSignal | null): Promise<RpcLog[]> {
    if (filter?.blockHash) throw new EtherscanUnsupported("eth_getLogs by blockHash");
    const addresses: string[] = filter?.address == null ? [] : Array.isArray(filter.address) ? filter.address : [filter.address];
    if (addresses.length === 0) throw new EtherscanUnsupported("eth_getLogs without an address");
    const from = hex(filter.fromBlock);
    const to = hex(filter.toBlock);
    const all: RpcLog[] = [];
    const combos = topicCombos(filter.topics);
    for (const a of [...new Set(addresses.map((x) => x.toLowerCase()))]) {
      // With few topic combinations Etherscan filters (a busy contract such as Uniswap's PoolManager has far
      // more logs than one query returns); otherwise every log of the address is fetched and filtered here.
      if (combos) {
        for (const c of combos) all.push(...(await logsFor(a, from, to, c, signal)));
      } else {
        for (const l of await logsFor(a, from, to, {}, signal)) if (topicsMatch(filter.topics, l.topics as string[])) all.push(l);
      }
    }
    all.sort((x, y) => {
      const b = BigInt(x.blockNumber as string) - BigInt(y.blockNumber as string);
      return b !== 0n ? (b < 0n ? -1 : 1) : Number(BigInt(x.logIndex as string) - BigInt(y.logIndex as string));
    });
    return all;
  }

  /** The `result` of one JSON-RPC request, or throws (EtherscanUnsupported for methods it cannot answer). */
  async function request(method: string, params: any[] = [], signal?: AbortSignal | null): Promise<unknown> {
    switch (method) {
      case "eth_chainId":
        return "0x" + opts.chainId.toString(16);
      case "eth_blockNumber":
        return proxy("eth_blockNumber", {}, signal);
      case "eth_getBlockByNumber":
        return proxy("eth_getBlockByNumber", { tag: hex(params[0]), boolean: params[1] ? "true" : "false" }, signal);
      case "eth_getTransactionByHash":
        return proxy("eth_getTransactionByHash", { txhash: params[0] }, signal);
      case "eth_getTransactionReceipt":
        return proxy("eth_getTransactionReceipt", { txhash: params[0] }, signal);
      case "eth_call": {
        const [tx, tag] = params;
        if (!tx?.to || !tx?.data) throw new EtherscanUnsupported("eth_call without to/data");
        return proxy("eth_call", { to: tx.to, data: tx.data, tag: tag ? String(tag) : "latest" }, signal);
      }
      case "eth_getCode":
        return proxy("eth_getCode", { address: params[0], tag: params[1] ?? "latest" }, signal);
      case "eth_getLogs":
        return getLogs(params[0], signal);
      default:
        throw new EtherscanUnsupported(method);
    }
  }

  /** A whole JSON-RPC request body (single or batch) answered as a JSON-RPC response body; stops once `signal` aborts. */
  async function answer(body: unknown, signal?: AbortSignal | null): Promise<unknown> {
    const parsed = typeof body === "string" ? JSON.parse(body) : body;
    const one = async (r: any) => ({ jsonrpc: "2.0", id: r?.id ?? null, result: await request(r?.method, r?.params ?? [], signal) });
    return Array.isArray(parsed) ? Promise.all(parsed.map(one)) : one(parsed);
  }

  return { request, answer, getLogs };
}
