// Pyth is the mark. Positions NEVER mark to the DEX pool the platform trades
// in — otherwise a trader moves the pool, triggers their own favourable
// liquidation, and drains the fund.
//
// Pyth's own confidence interval doubles as a circuit breaker. The band widens
// during exactly the moves that cause gapped liquidations, so when it exceeds
// the threshold the market halts new positions and liquidations PAUSE rather
// than firing on a bad print.
import { HermesClient } from "@pythnetwork/hermes-client";
import { BPS, PRICE, mulDiv, mulDivUp } from "../core/money.js";

export interface PriceUpdate {
  marketId: string;
  /** PRICE 8dp. */
  price: bigint;
  /** PRICE 8dp. Pyth's confidence band, same scale as price. */
  confidence: bigint;
  publishedAt: Date;
}

/**
 * Pyth publishes an integer mantissa plus a negative exponent. Rescale to 8dp.
 *
 * `round` exists for the confidence band. A feed finer than 8dp truncates, and
 * truncating a confidence band DOWN reports less uncertainty than Pyth actually
 * published — a breaker that trips slightly later than it should. The band
 * rounds up so the error, when there is one, is on the side of halting.
 */
export function normalisePythPrice(
  price: string,
  expo: number,
  round: "down" | "up" = "down",
): bigint {
  if (expo > 0) throw new Error(`normalisePythPrice: unsupported positive exponent ${expo}`);
  const mantissa = BigInt(price);
  const feedScale = 10n ** BigInt(-expo);
  return round === "up"
    ? mulDivUp(mantissa, PRICE, feedScale)
    : mulDiv(mantissa, PRICE, feedScale);
}

/**
 * The band as a fraction of price, rounded UP.
 *
 * `mulDiv` here would undo the round-up normalisePythPrice performs: the band
 * is widened on the way in precisely so the breaker errs toward halting, and
 * truncating the ratio immediately afterwards gives back up to a full bps —
 * 1% of the default 100 bps threshold, every print.
 */
export function confidenceBps(u: PriceUpdate): bigint {
  if (u.price <= 0n) return BPS;
  return mulDivUp(u.confidence, BPS, u.price);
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

/** The slice of EventSource this module drives. Structural, so it is fakeable. */
export interface PriceStream {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/**
 * Wire a stream up to a callback.
 *
 * Split out from `subscribe` so the handlers can be exercised without a live
 * Hermes connection — `subscribe` itself is a constructor call and a network
 * round trip, and untested handlers on a feed that gates liquidations is how
 * the failure below went unnoticed in the first place.
 */
export function attachStreamHandlers(
  stream: PriceStream,
  byFeed: Map<string, string>,
  onUpdate: (u: PriceUpdate) => void,
): void {
  // An unset onerror is a SILENT failure. The eventsource library reconnects on
  // its own, so a dropped connection, a DNS failure or Hermes returning 5xx all
  // present as simply no more price updates — indistinguishable from a quiet
  // market, while the engine stops liquidating entirely. Logging is the
  // minimum; it is the only thing that makes the outage visible at all.
  stream.onerror = (event: unknown) => {
    console.error("pyth subscribe: stream error, the library will reconnect", event);
  };

  stream.onmessage = (event: MessageEvent) => {
    // A throw here propagates into the eventsource library's read loop and
    // tears down the SSE connection (it rejects the in-flight fetch, which
    // the library handles by reconnecting) — losing live updates on exactly
    // the kind of feed whose confidence band is the liquidation circuit
    // breaker. A malformed envelope must skip only this message, and one bad
    // entry inside an otherwise-valid `parsed[]` must not discard its
    // siblings, so the two are guarded separately.
    let payload: { parsed?: ParsedPriceEntry[] };
    try {
      payload = JSON.parse(event.data as string) as { parsed?: ParsedPriceEntry[] };
    } catch (err) {
      console.error("pyth subscribe: malformed message envelope, skipping", err);
      return;
    }

    for (const entry of payload.parsed ?? []) {
      try {
        const marketId = byFeed.get(entry.id.replace(/^0x/, "").toLowerCase());
        if (!marketId) continue;
        onUpdate({
          marketId,
          price: normalisePythPrice(entry.price.price, entry.price.expo),
          confidence: normalisePythPrice(entry.price.conf, entry.price.expo, "up"),
          publishedAt: new Date(entry.price.publish_time * 1_000),
        });
      } catch (err) {
        console.error("pyth subscribe: malformed price entry, skipping", entry, err);
      }
    }
  };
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

  // The cast is structural only: EventSource types both handlers against the
  // `eventsource` package's own nominal ErrorEvent class, which reaches this
  // project as a transitive dependency of hermes-client and is not something
  // this module should import or inspect — it is logged, not read.
  attachStreamHandlers(stream as unknown as PriceStream, byFeed, onUpdate);

  return () => stream.close();
}
