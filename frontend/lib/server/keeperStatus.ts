// The keeper wallet's native balance per live chain, for the admin RPC pill and the fee-wallets view. Server-side only:
// reads go through serverRpcUrl (which may carry a private RPC key), so it must never be imported by client code.
//
// The address is public (config/chainConstants.ts keeper); nothing here is secret. A failed read is a row with
// level "unknown" and a short error, never a thrown error: one dead RPC must not blank the admin panel.
import "server-only";
import { createPublicClient, formatEther, http } from "viem";
import { chains, serverRpcUrl, toViemChain } from "@/config/chains";
import { chainConstants } from "@/config/chainConstants";
import { liveChains } from "@/lib/chainRegistry";
import { keeperLevel, type KeeperLevel } from "./keeperLevel";

export { KEEPER_CRITICAL, KEEPER_LOW, type KeeperLevel } from "./keeperLevel";

export type KeeperRow = {
  chainName: string;
  address: string;
  balance: number | null;
  symbol: string;
  level: KeeperLevel;
  explorerUrl: string;
  error: string | null;
};

const TIMEOUT_MS = 10_000;
const CACHE_MS = 60_000;

async function readRow(chain: (typeof chains)[number], address: `0x${string}`): Promise<KeeperRow> {
  const base = { chainName: chain.name, address, symbol: chain.nativeCurrencyLabel, explorerUrl: `${chain.explorerUrl}/address/${address}` };
  try {
    const client = createPublicClient({ chain: toViemChain(chain), transport: http(serverRpcUrl(chain), { timeout: TIMEOUT_MS, retryCount: 1 }) });
    const balance = Number(formatEther(await client.getBalance({ address })));
    return { ...base, balance, level: keeperLevel(balance), error: null };
  } catch {
    // The error text is not passed on: a transport failure can echo the RPC URL, and a private RPC URL carries its key.
    return { ...base, balance: null, level: "unknown", error: "RPC unreachable" };
  }
}

let cached: { at: number; rows: KeeperRow[] } | null = null;
let inFlight: Promise<KeeperRow[]> | null = null;

/** One row per live chain that has a keeper, read in parallel and cached for 60 s (two admins, or the pill's poll from
 *  two tabs, then cost no extra RPC calls). Empty when no live chain has a keeper. */
export async function getKeeperStatus(): Promise<KeeperRow[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.rows;
  if (inFlight) return inFlight;
  const live = new Set(liveChains().map((c) => c.slug));
  const targets = chains.flatMap((chain) => {
    const keeper = chainConstants(chain.slug).keeper;
    return keeper && live.has(chain.slug) ? [{ chain, keeper }] : [];
  });
  inFlight = Promise.all(targets.map(({ chain, keeper }) => readRow(chain, keeper)))
    .then((rows) => {
      cached = { at: Date.now(), rows };
      return rows;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
