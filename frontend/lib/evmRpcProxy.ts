// The rules of /api/rpc/evm/[chainId], the backup route for a visitor whose browser cannot reach a chain's public RPC
// (a DNS filter blocking the chain's domain, or the RPC refusing with 429). Reads only: a wallet sends its own
// transactions through its own RPC, so nothing here can broadcast one.

export const ALLOWED_EVM_METHODS: ReadonlySet<string> = new Set([
  "eth_blockNumber", "eth_call", "eth_chainId", "eth_estimateGas", "eth_feeHistory", "eth_gasPrice", "eth_getBalance",
  "eth_getBlockByNumber", "eth_getCode", "eth_getTransactionByHash", "eth_getTransactionCount",
  "eth_getTransactionReceipt", "eth_maxPriorityFeePerGas", "eth_simulateV1",
]);

/** The chains whose browser reads have the backup route. Each needs RPC_URL_<CHAIN> in the server's env. */
export const BACKUP_RPC_CHAIN_IDS: ReadonlySet<number> = new Set([4663]);

/** Where a browser reads this chain, in order: its public RPC, then this site's backup route where there is one. */
export function browserRpcUrls(chainId: number, publicUrl: string, origin: string | undefined): string[] {
  return origin && BACKUP_RPC_CHAIN_IDS.has(chainId) ? [publicUrl, `${origin}/api/rpc/evm/${chainId}`] : [publicUrl];
}

export const MAX_EVM_BATCH = 20;

/** The number of calls in a JSON-RPC body, or why it is refused. */
export function checkEvmRpcBody(body: unknown): { ok: true; calls: number } | { ok: false; reason: string } {
  const calls = Array.isArray(body) ? body : [body];
  if (calls.length === 0 || calls.length > MAX_EVM_BATCH) return { ok: false, reason: "batch size" };
  for (const c of calls) {
    const method = (c as { method?: unknown } | null)?.method;
    if (typeof method !== "string" || !ALLOWED_EVM_METHODS.has(method)) return { ok: false, reason: "method not allowed" };
  }
  return { ok: true, calls: calls.length };
}

/** A fixed one-minute window: each client has its own budget and all clients share a total, which bounds what the
 *  paid RPC can be made to serve. A refused request uses none of the shared total. */
export function createRpcBudget(perClient: number, total: number, windowMs = 60_000) {
  let start = 0;
  let used = 0;
  let clients = new Map<string, number>();
  return function take(key: string, calls: number, now: number): boolean {
    if (now - start >= windowMs) {
      start = now;
      used = 0;
      clients = new Map();
    }
    const mine = (clients.get(key) ?? 0) + calls;
    if (mine > perClient || used + calls > total) return false;
    clients.set(key, mine);
    used += calls;
    return true;
  };
}
