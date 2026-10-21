// Reads each Alchemy account's monthly usage from the Admin API. Server-side only: it holds account access keys, so
// it must never be imported by client code (the `server-only` package is not installed here to enforce it).
//
// ALCHEMY_USAGE_ACCOUNTS="label=accessKey,label2=accessKey2". These are account access keys with the
// ADMIN_USAGE_READ scope, not RPC app keys. No key is logged or returned; a failure becomes "Alchemy <status>".
import "server-only";
import { errorRow, mapUsageSummary, parseUsageAccounts, type AlchemyAccount, type AlchemyUsageRow } from "./alchemyUsageParse";

export type { AlchemyUsageRow } from "./alchemyUsageParse";

const SUMMARY_URL = "https://admin-api.alchemy.com/v1/usage/summary";
const TIMEOUT_MS = 10_000;
const CACHE_MS = 60_000;

async function fetchAccount({ label, accessKey }: AlchemyAccount): Promise<AlchemyUsageRow> {
  try {
    const res = await fetch(SUMMARY_URL, {
      headers: { Authorization: `Bearer ${accessKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return errorRow(label, `Alchemy ${res.status}`);
    return mapUsageSummary(label, await res.json());
  } catch (e) {
    // The error text is not passed on: a fetch failure can echo the request.
    return errorRow(label, (e as Error)?.name === "TimeoutError" ? "Alchemy timeout" : "Alchemy unreachable");
  }
}

let cached: { at: number; rows: AlchemyUsageRow[] } | null = null;
let inFlight: Promise<AlchemyUsageRow[]> | null = null;

/** One row per configured account, fetched in parallel and cached for 60 s (a second admin, or the 60 s poll from two
 *  tabs, then costs no extra Admin API calls). Empty when ALCHEMY_USAGE_ACCOUNTS is unset. */
export async function getAlchemyUsage(): Promise<AlchemyUsageRow[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.rows;
  if (inFlight) return inFlight;
  const accounts = parseUsageAccounts(process.env.ALCHEMY_USAGE_ACCOUNTS);
  inFlight = Promise.all(accounts.map(fetchAccount))
    .then((rows) => {
      cached = { at: Date.now(), rows };
      return rows;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
