// Pyth is the mark. Positions NEVER mark to the DEX pool the platform trades
// in — otherwise a trader moves the pool, triggers their own favourable
// liquidation, and drains the fund.
//
// Pyth's own confidence interval doubles as a circuit breaker. The band widens
// during exactly the moves that cause gapped liquidations, so when it exceeds
// the threshold the market halts new positions and liquidations PAUSE rather
// than firing on a bad print.
import { HermesClient } from "@pythnetwork/hermes-client";
import { BPS, PRICE, mulDiv } from "../core/money.js";

export interface PriceUpdate {
  marketId: string;
  /** PRICE 8dp. */
  price: bigint;
  /** PRICE 8dp. Pyth's confidence band, same scale as price. */
  confidence: bigint;
  publishedAt: Date;
}

/** Pyth publishes an integer mantissa plus a negative exponent. Rescale to 8dp. */
export function normalisePythPrice(price: string, expo: number): bigint {
  if (expo > 0) throw new Error(`normalisePythPrice: unsupported positive exponent ${expo}`);
  const mantissa = BigInt(price);
  const feedScale = 10n ** BigInt(-expo);
  return mulDiv(mantissa, PRICE, feedScale);
}

export function confidenceBps(u: PriceUpdate): bigint {
  if (u.price <= 0n) return BPS;
  return mulDiv(u.confidence, BPS, u.price);
}

export function shouldHalt(u: PriceUpdate, breakerBps: bigint): boolean {
  if (u.price <= 0n) return true;
  return confidenceBps(u) > breakerBps;
}

const HERMES_URL = process.env.PYTH_HERMES_URL ?? "https://hermes.pyth.network";

interface ParsedPriceEntry {
  id: string;
  price: { price: string; conf: string; expo: number; publish_time: number };
}

/**
 * Subscribe to a set of feeds. Returns an unsubscribe function.
 *
 * `feedIds` maps market id -> Pyth feed id, so the caller never has to know a
 * feed id and the engine never has to know a market symbol. Feed ids may or
 * may not carry a `0x` prefix; normalise on both sides of the lookup.
 */
export async function subscribe(
  feedIds: Map<string, string>,
  onUpdate: (u: PriceUpdate) => void,
): Promise<() => void> {
  const client = new HermesClient(HERMES_URL);
  const byFeed = new Map(
    Array.from(feedIds, ([market, feed]) => [feed.replace(/^0x/, "").toLowerCase(), market]),
  );

  // `parsed: true` is required — without it Hermes only sends the binary
  // update payload, and `payload.parsed` is always undefined.
  const stream = await client.getPriceUpdatesStream(Array.from(feedIds.values()), {
    parsed: true,
  });

  stream.onmessage = (event: MessageEvent) => {
    const payload = JSON.parse(event.data as string) as { parsed?: ParsedPriceEntry[] };
    for (const entry of payload.parsed ?? []) {
      const marketId = byFeed.get(entry.id.replace(/^0x/, "").toLowerCase());
      if (!marketId) continue;
      onUpdate({
        marketId,
        price: normalisePythPrice(entry.price.price, entry.price.expo),
        confidence: normalisePythPrice(entry.price.conf, entry.price.expo),
        publishedAt: new Date(entry.price.publish_time * 1_000),
      });
    }
  };

  return () => stream.close();
}
