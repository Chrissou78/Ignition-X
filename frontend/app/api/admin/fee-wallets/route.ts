import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createPublicClient, http, formatEther, formatUnits } from "viem";
import { mainnet, arbitrum, base, optimism, polygon, bsc, avalanche, linea, monad } from "viem/chains";
import { Connection, PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { chains } from "@/config/chains";
import { chainConstants } from "@/config/chainConstants";
import { defaultLiveChain } from "@/lib/chainRegistry";
import { erc20Abi, poolAbi } from "@/config/abis";
import { sqrtPriceX96ToPrice } from "@/lib/uniswapMath";
import { verifyAdmin } from "@/lib/adminAuth";
import { adminListFilter } from "@/lib/v2/listing";
import { getKeeperStatus } from "@/lib/server/keeperStatus";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

// Cap on how many launched tokens we'll check in one refresh. Each token is
// one balanceOf, plus a slot0 only for the ones actually holding something —
// so the cost scales with launches, and this stops a chain with hundreds of
// launches from turning an admin page refresh into a thousand RPC calls.
const MAX_TOKENS_CHECKED = 150;

// Read-only balance snapshot for the platform's real-money fee wallets,
// across every chain Ignition X's swap actually touches — not just
// Robinhood. Two distinct wallets, per the addresses given directly (the
// cross-chain one isn't wired into config/chains.ts at all):
//   - the platform fee multisig, per chain in config/chainConstants.ts
//     (feeSafe; today only Robinhood's, matching config/chains.ts's
//     platformFeeRecipient for the "robinhood" entry)
//   - the LI.FI cross-chain fee wallet, which is a DIFFERENT address per
//     chain family (one EVM address reused across every EVM chain, plus
//     one each for Solana/Sui/Tron — those three ecosystems don't share an
//     address format with EVM or each other).
const CROSS_CHAIN_EVM = "0x25f39aE9329bA372D13b09E2Ae31A862dfB72be9";
const CROSS_CHAIN_SOL = "VFQKD5PTv4jbbZ4gb5dk5m5Kz7Na41EYX1W9GPMbSDG";
const CROSS_CHAIN_SUI = "0x69f6d576c8f67e3d7bd1a4e24f8993f30502aa03bae83e8f5a361277cdb4a171";
const CROSS_CHAIN_TRON = "TCGE3JwMfMXiF26xiEJyXvTXb2tutdDXxR";

// Server-only: the paid RPC URL carries its key (never a NEXT_PUBLIC_ variable, which ships to the browser).
const SOLANA_RPC_URL = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
// NOT lib/lifi.ts's default (https://fullnode.mainnet.sui.io:443) — confirmed
// live that Sui Foundation's own public fullnodes have already dropped
// suix_getBalance ("Method not found... JSON-RPC on public fullnodes has
// been deprecated"), full decommission planned ~Oct 2026. publicnode's
// mirror still serves the legacy JSON-RPC surface. lib/lifi.ts likely needs
// this same fix — flagging separately, out of scope for this route.
const SUI_RPC_URL = process.env.NEXT_PUBLIC_SUI_RPC_URL ?? "https://sui-rpc.publicnode.com";

// Every external EVM chain the bridge lets a user swap FROM (same list as
// app/providers.tsx's BRIDGE_EXTERNAL_CHAINS) — the cross-chain fee wallet
// can end up holding native gas-token dust/fees on any of these, not just
// Robinhood itself.
const EXTERNAL_EVM_CHAINS = [mainnet, arbitrum, base, optimism, polygon, bsc, avalanche, linea, monad];

async function readOrNull<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

// One CoinGecko simple-price call for every native coin these wallets can
// hold, instead of a per-chain lookup — same handful of symbols repeat
// across chains (every ETH L2 here prices off plain "ethereum").
const COINGECKO_IDS: Record<string, string> = {
  ETH: "ethereum",
  POL: "matic-network", // CoinGecko still lists Polygon's token under its old id post-rename
  MATIC: "matic-network",
  BNB: "binancecoin",
  AVAX: "avalanche-2",
  MON: "monad",
  SOL: "solana",
  SUI: "sui",
  TRX: "tron",
};

async function fetchUsdPrices(symbols: string[]): Promise<Record<string, number>> {
  const ids = Array.from(new Set(symbols.map((s) => COINGECKO_IDS[s]).filter(Boolean)));
  if (ids.length === 0) return {};
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=usd`, {
      // Admin dashboard refresh cadence doesn't need live-tick prices — a
      // minute-stale price is fine and keeps this from hammering the free
      // CoinGecko tier on every page load.
      next: { revalidate: 60 },
    });
    const json = (await res.json()) as Record<string, { usd?: number }>;
    const bySymbol: Record<string, number> = {};
    for (const [symbol, id] of Object.entries(COINGECKO_IDS)) {
      if (json[id]?.usd !== undefined) bySymbol[symbol] = json[id].usd as number;
    }
    return bySymbol;
  } catch {
    return {};
  }
}

function usdValue(balance: string | number | null, symbol: string, prices: Record<string, number>): number | null {
  if (balance === null) return null;
  const price = prices[symbol];
  if (price === undefined) return null;
  return Number(balance) * price;
}

async function getEvmBalance(
  chainId: number,
  name: string,
  rpcUrl: string | undefined,
  explorerUrl: string | undefined,
  address: `0x${string}`,
  nativeSymbol: string,
  prices: Record<string, number>
) {
  const client = createPublicClient({
    chain: { id: chainId, name, nativeCurrency: { decimals: 18, name: nativeSymbol, symbol: nativeSymbol }, rpcUrls: { default: { http: [rpcUrl ?? ""] } } } as any,
    transport: http(rpcUrl),
  });
  const balanceRaw = await readOrNull(() => client.getBalance({ address }));
  const balance = balanceRaw !== null ? formatEther(balanceRaw) : null;
  return {
    chainId,
    name,
    balance,
    symbol: nativeSymbol,
    usd: usdValue(balance, nativeSymbol, prices),
    explorerUrl: explorerUrl ? `${explorerUrl}/address/${address}` : null,
  };
}

async function getSolanaBalance(address: string) {
  try {
    const connection = new Connection(SOLANA_RPC_URL, "confirmed");
    const lamports = await connection.getBalance(new PublicKey(address));
    return lamports / LAMPORTS_PER_SOL;
  } catch {
    return null;
  }
}

async function getSuiBalance(address: string) {
  try {
    const res = await fetch(SUI_RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "suix_getBalance", params: [address] }),
    });
    const json = await res.json();
    const totalBalance = json?.result?.totalBalance;
    return totalBalance ? Number(totalBalance) / 1e9 : null; // MIST -> SUI, 9 decimals
  } catch {
    return null;
  }
}

async function getTronBalance(address: string) {
  try {
    const res = await fetch(`https://api.trongrid.io/v1/accounts/${address}`);
    const json = await res.json();
    const sun = json?.data?.[0]?.balance;
    return typeof sun === "number" ? sun / 1_000_000 : 0; // an account with 0 TRX simply has no `balance` field
  } catch {
    return null;
  }
}

interface TokenHolding {
  symbol: string;
  name: string;
  address: string;
  balance: string;
  usd: number | null;
  explorerUrl: string | null;
}

/// Every ERC-20 the fee multisig is actually holding on Robinhood: WETH (the
/// asset LP fees and the platform's swap cut arrive in) plus every token
/// launched on the platform, since a launch's own token can land here too.
///
/// Zero balances are dropped rather than listed — the interesting signal is
/// "what is sitting here waiting to be moved", and a wall of 0.0000 rows
/// buries it. Priced by reading each token's own Uniswap pool (WETH per
/// token) and multiplying by the ETH price, because a platform-launched
/// token has no CoinGecko listing to look up.
async function getMultisigTokenHoldings(
  chain: (typeof chains)[number],
  holder: `0x${string}`,
  ethUsd: number | undefined
): Promise<{ weth: TokenHolding | null; tokens: TokenHolding[] }> {
  const client = createPublicClient({
    chain: { id: chain.chainId, name: chain.name, nativeCurrency: { decimals: 18, name: chain.nativeCurrencyLabel, symbol: chain.nativeCurrencyLabel }, rpcUrls: { default: { http: [chain.rpcUrl] } } } as any,
    transport: http(chain.rpcUrl),
  });

  const explorer = (addr: string) => (chain.explorerUrl ? `${chain.explorerUrl}/address/${addr}` : null);

  const readBalance = (token: `0x${string}`) =>
    readOrNull(() => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] }) as Promise<bigint>);

  // WETH first — always shown even at zero, since it's the asset the platform
  // fee split actually pays out in and "0" is itself the answer to "is there
  // anything to sweep".
  const wethRaw = await readBalance(chain.wethAddress);
  const wethBalance = wethRaw !== null ? formatEther(wethRaw) : null;
  const weth: TokenHolding | null =
    wethBalance === null
      ? null
      : {
          symbol: `W${chain.nativeCurrencyLabel}`,
          name: `Wrapped ${chain.nativeCurrencyLabel}`,
          address: chain.wethAddress,
          balance: wethBalance,
          usd: ethUsd !== undefined ? Number(wethBalance) * ethUsd : null,
          explorerUrl: explorer(chain.wethAddress),
        };

  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chain.slug).single();
  if (!chainRow) return { weth, tokens: [] };

  // adminListFilter: with V2 off the list is V1 only, as before (lib/v2/listing.ts). A V2 token has no pool
  // contract, so it is listed by balance without a USD value.
  const { data: launches } = await adminListFilter(
    supabaseAdmin
      .from("launches")
      .select("token_address, symbol, name, pool_address")
      .eq("chain_id", chainRow.id),
  )
    .order("block_number", { ascending: false })
    .limit(MAX_TOKENS_CHECKED);

  if (!launches || launches.length === 0) return { weth, tokens: [] };

  const balances = await Promise.all(
    launches.map(async (l) => ({ launch: l, raw: await readBalance(l.token_address as `0x${string}`) }))
  );

  const held = balances.filter((b): b is { launch: (typeof launches)[number]; raw: bigint } => b.raw !== null && b.raw > 0n);

  const tokens = await Promise.all(
    held.map(async ({ launch, raw }) => {
      const balance = formatUnits(raw, 18);
      let usd: number | null = null;
      if (ethUsd !== undefined && launch.pool_address) {
        const slot0 = await readOrNull(
          () => client.readContract({ address: launch.pool_address as `0x${string}`, abi: poolAbi, functionName: "slot0" }) as Promise<readonly [bigint, ...unknown[]]>
        );
        if (slot0) {
          // token0 is whichever address sorts lower — same rule Uniswap V3
          // uses, and the only thing that decides which way slot0's price
          // needs inverting.
          const projectTokenIsToken0 = (launch.token_address as string).toLowerCase() < chain.wethAddress.toLowerCase();
          const wethPerToken = sqrtPriceX96ToPrice(slot0[0], projectTokenIsToken0);
          usd = Number(balance) * wethPerToken * ethUsd;
        }
      }
      return {
        symbol: launch.symbol as string,
        name: launch.name as string,
        address: launch.token_address as string,
        balance,
        usd,
        explorerUrl: explorer(launch.token_address as string),
      };
    })
  );

  // Biggest first — this list exists to answer "what's worth sweeping".
  tokens.sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || Number(b.balance) - Number(a.balance));

  return { weth, tokens };
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  // The chain whose platform fee Safe this view reads (config/chainConstants.ts feeSafe): Robinhood today. The
  // response keys keep their robinhood-era names, which the admin page reads.
  const feeChain = chains.find((c) => chainConstants(c.slug).feeSafe !== null);
  const feeSafe = feeChain ? chainConstants(feeChain.slug).feeSafe : null;
  const nativeSymbol = feeChain?.nativeCurrencyLabel ?? "ETH";

  const prices = await fetchUsdPrices(["ETH", "POL", "BNB", "AVAX", "MON", "SOL", "SUI", "TRX"]);
  // The keeper wallet that pays the fee-sweep gas (cached 60 s, never throws: a dead RPC is a row with level "unknown").
  const keeperPromise = getKeeperStatus();

  const [robinhoodMultisigBalance, evmBalances, solBalance, suiBalance, tronBalance] = await Promise.all([
    feeChain
      ? readOrNull(async () => {
          const client = createPublicClient({
            chain: { id: feeChain.chainId, name: feeChain.name, nativeCurrency: { decimals: 18, name: nativeSymbol, symbol: nativeSymbol }, rpcUrls: { default: { http: [feeChain.rpcUrl] } } } as any,
            transport: http(feeChain.rpcUrl),
          });
          return formatEther(await client.getBalance({ address: feeSafe! }));
        })
      : Promise.resolve(null),
    Promise.all([
      ...(feeChain
        ? [getEvmBalance(feeChain.chainId, feeChain.name, feeChain.rpcUrl, feeChain.explorerUrl, CROSS_CHAIN_EVM as `0x${string}`, feeChain.nativeCurrencyLabel, prices)]
        : []),
      ...EXTERNAL_EVM_CHAINS.map((c) =>
        getEvmBalance(c.id, c.name, c.rpcUrls.default.http[0], c.blockExplorers?.default.url, CROSS_CHAIN_EVM as `0x${string}`, c.nativeCurrency.symbol, prices)
      ),
    ]),
    getSolanaBalance(CROSS_CHAIN_SOL),
    getSuiBalance(CROSS_CHAIN_SUI),
    getTronBalance(CROSS_CHAIN_TRON),
  ]);

  // ERC-20 side of the same multisig — WETH plus every launched token it
  // holds. Separate from the Promise.all above because it needs the ETH price
  // that call's `prices` lookup provides.
  const multisigHoldings = feeChain
    ? await getMultisigTokenHoldings(feeChain, feeSafe!, prices[nativeSymbol])
    : { weth: null, tokens: [] };

  return NextResponse.json({
    keeper: await keeperPromise,
    robinhoodMultisig: {
      address: feeSafe,
      chain: feeChain?.name ?? defaultLiveChain().shortName,
      balance: robinhoodMultisigBalance,
      symbol: nativeSymbol,
      usd: usdValue(robinhoodMultisigBalance, nativeSymbol, prices),
      explorerUrl: feeChain ? `${feeChain.explorerUrl}/address/${feeSafe}` : null,
      weth: multisigHoldings.weth,
      tokens: multisigHoldings.tokens,
      tokensChecked: MAX_TOKENS_CHECKED,
    },
    crossChain: {
      evm: { address: CROSS_CHAIN_EVM, chains: evmBalances },
      solana: {
        address: CROSS_CHAIN_SOL,
        balance: solBalance,
        symbol: "SOL",
        usd: usdValue(solBalance, "SOL", prices),
        explorerUrl: `https://solscan.io/account/${CROSS_CHAIN_SOL}`,
      },
      sui: {
        address: CROSS_CHAIN_SUI,
        balance: suiBalance,
        symbol: "SUI",
        usd: usdValue(suiBalance, "SUI", prices),
        explorerUrl: `https://suiscan.xyz/mainnet/account/${CROSS_CHAIN_SUI}`,
      },
      tron: {
        address: CROSS_CHAIN_TRON,
        balance: tronBalance,
        symbol: "TRX",
        usd: usdValue(tronBalance, "TRX", prices),
        explorerUrl: `https://tronscan.org/#/address/${CROSS_CHAIN_TRON}`,
      },
    },
  });
}
