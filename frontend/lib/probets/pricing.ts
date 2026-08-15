// Server-side USD pricing for stakes and deposits. SERVER ONLY.
//
// Everywhere else in this app a token price is a display aid — hooks/
// useTokenPrices.ts says so in its own comment. Here it is the exchange rate
// at which real money enters a custodial ledger, so it is computed on the
// server and a client-supplied price is never trusted for anything.
//
// THE ATTACK THIS FILE EXISTS TO BLOCK
// A launched token with a thin pool can be pumped by its own holder for a few
// hundred dollars. If we credit a deposit at that quoted price, they deposit
// the token, take a balance denominated in dollars, and withdraw real ETH —
// the platform eats the difference when the pool falls back. It is the
// standard way custodial venues get drained by their own listings.
//
// So a token's acceptable size is tied to the pool backing it: below
// MIN_LIQUIDITY_USD it cannot be used at all, and above it, one deposit may
// not exceed MAX_POOL_SHARE of the pool it would have to be sold into. That
// is a blunt instrument and it is meant to be — it bounds the loss rather
// than pretending to detect manipulation.
import { ChainUiConfig } from "@/config/chains";

/** A pool this thin can be moved far enough, cheaply enough, that no quote
 *  from it is worth acting on. */
export const MIN_LIQUIDITY_USD = 20_000;

/** No single stake or deposit may exceed this share of the liquidity backing
 *  the token, because that is roughly what the platform would have to sell
 *  into to realise it. */
export const MAX_POOL_SHARE = 0.02;

export interface TokenQuote {
  address: string;
  symbol: string | null;
  priceUsd: number;
  /** Deepest pool found for this token on this chain, in USD. */
  liquidityUsd: number;
  /** Ceiling on a single stake or deposit in this token, in USD. Infinity for
   *  the chain's own gas token and for USDG, which are not pool-priced by us. */
  maxUsd: number;
}

/** A quote we refused, and why — surfaced to the user verbatim so a rejected
 *  deposit is never just "failed". */
export interface QuoteRefusal {
  refused: true;
  reason: string;
}

export type QuoteResult = TokenQuote | QuoteRefusal;

/** Generic so it narrows both quoteToken's and valueInUsd's return — every
 *  refusal in this file is the same shape, and each caller must handle it. */
export function isRefusal<T>(q: T | QuoteRefusal): q is QuoteRefusal {
  return (q as QuoteRefusal)?.refused === true;
}

interface DexPair {
  chainId?: string;
  baseToken?: { address?: string; symbol?: string };
  quoteToken?: { address?: string; symbol?: string };
  priceUsd?: string;
  priceNative?: string;
  liquidity?: { usd?: number };
}

/**
 * Deepest-pool price for one token, restricted to this chain.
 *
 * The chain filter matters: the same address exists on other chains, and
 * Dexscreener returns pairs from all of them. Without it, a token could be
 * priced off an unrelated contract that merely shares its address.
 *
 * Exported for the custody view, which has to VALUE what the wallet is
 * holding even when the token would be refused as a stake. quoteToken below
 * is the one to use for anything that credits a balance — it applies the
 * eligibility rules this function deliberately does not.
 */
export async function fetchDexPrice(
  chain: ChainUiConfig,
  address: string
): Promise<{ priceUsd: number; liquidityUsd: number; symbol: string | null } | null> {
  if (!chain.dexscreenerSlug) return null;

  let json: { pairs?: DexPair[] } | null = null;
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${address}`, {
      next: { revalidate: 30 },
    });
    if (!res.ok) return null;
    json = await res.json();
  } catch {
    return null;
  }

  const target = address.toLowerCase();
  let best: { priceUsd: number; liquidityUsd: number; symbol: string | null } | null = null;

  for (const pair of json?.pairs ?? []) {
    if (pair.chainId !== chain.dexscreenerSlug) continue;
    const liquidityUsd = Number(pair.liquidity?.usd) || 0;
    const basePrice = parseFloat(String(pair.priceUsd));
    if (!Number.isFinite(basePrice) || basePrice <= 0) continue;

    // Our token as the base side: priceUsd is already its price.
    if (pair.baseToken?.address?.toLowerCase() === target) {
      if (!best || liquidityUsd > best.liquidityUsd) {
        best = { priceUsd: basePrice, liquidityUsd, symbol: pair.baseToken?.symbol ?? null };
      }
      continue;
    }

    // Our token as the quote side — WETH's usual role. Both prices are quoted
    // against the base token, so the quote token's own USD price falls out of
    // the ratio. Without this branch WETH never gets priced at all.
    if (pair.quoteToken?.address?.toLowerCase() === target) {
      const priceNative = parseFloat(String(pair.priceNative));
      if (!Number.isFinite(priceNative) || priceNative <= 0) continue;
      const priceUsd = basePrice / priceNative;
      if (!best || liquidityUsd > best.liquidityUsd) {
        best = { priceUsd, liquidityUsd, symbol: pair.quoteToken?.symbol ?? null };
      }
    }
  }

  return best;
}

const NATIVE_SENTINEL = "0x0000000000000000000000000000000000000000";

/** True for the chain's gas token, however it was addressed. */
export function isNativeAsset(chain: ChainUiConfig, address: string): boolean {
  const a = address.toLowerCase();
  return a === NATIVE_SENTINEL || a === chain.wethAddress.toLowerCase();
}

function isUsdg(chain: ChainUiConfig, address: string): boolean {
  return !!chain.usdgAddress && address.toLowerCase() === chain.usdgAddress.toLowerCase();
}

/**
 * What one unit of this token is worth in dollars right now, and how much of
 * it we are willing to take in one go.
 *
 * Native ETH is priced off its own WETH pool. USDG is priced off its pool too
 * rather than assumed to be a dollar: pinning a stablecoin at 1.0 is exactly
 * the assumption that costs money on the day it stops being true, and a
 * failed lookup returning "no price" is a far better outcome than a wrong one.
 */
export async function quoteToken(chain: ChainUiConfig, address: string): Promise<QuoteResult> {
  const native = isNativeAsset(chain, address);
  const usdg = isUsdg(chain, address);
  const lookupAddress = native ? chain.wethAddress : address;

  const found = await fetchDexPrice(chain, lookupAddress);
  if (!found || found.priceUsd <= 0) {
    return {
      refused: true,
      reason: native
        ? "Can't price ETH right now — try again in a moment."
        : "No price for this token. It needs a tracked pool before it can be used here.",
    };
  }

  // The gas token and USDG are the assets the platform actually holds and
  // pays out in, so their size is not bounded by one pool's depth the way a
  // launched token's is.
  if (native || usdg) {
    return {
      address: lookupAddress.toLowerCase(),
      symbol: native ? chain.nativeCurrencyLabel : found.symbol ?? "USDG",
      priceUsd: found.priceUsd,
      liquidityUsd: found.liquidityUsd,
      maxUsd: Infinity,
    };
  }

  if (found.liquidityUsd < MIN_LIQUIDITY_USD) {
    return {
      refused: true,
      reason:
        `This token's pool holds about $${Math.round(found.liquidityUsd).toLocaleString()}. ` +
        `PROBETS needs at least $${MIN_LIQUIDITY_USD.toLocaleString()} of liquidity before a token can be ` +
        `staked, because a smaller pool's price can be moved for less than the bet is worth.`,
    };
  }

  return {
    address: address.toLowerCase(),
    symbol: found.symbol,
    priceUsd: found.priceUsd,
    liquidityUsd: found.liquidityUsd,
    maxUsd: found.liquidityUsd * MAX_POOL_SHARE,
  };
}

/** Value an amount of a token in dollars, refusing anything the pool cannot
 *  carry. `amount` is a human-readable decimal amount, not wei. */
export async function valueInUsd(
  chain: ChainUiConfig,
  address: string,
  amount: number
): Promise<{ usd: number; quote: TokenQuote } | QuoteRefusal> {
  const quote = await quoteToken(chain, address);
  if (isRefusal(quote)) return quote;

  const usd = amount * quote.priceUsd;
  if (!Number.isFinite(usd) || usd <= 0) {
    return { refused: true, reason: "That amount doesn't come to a usable dollar value." };
  }
  if (usd > quote.maxUsd) {
    return {
      refused: true,
      reason:
        `$${Math.round(usd).toLocaleString()} is more than PROBETS will take in ${quote.symbol ?? "this token"} ` +
        `at once (limit $${Math.round(quote.maxUsd).toLocaleString()}, which is ` +
        `${MAX_POOL_SHARE * 100}% of its pool). Use ETH or USDG for a stake this size.`,
    };
  }
  return { usd, quote };
}
