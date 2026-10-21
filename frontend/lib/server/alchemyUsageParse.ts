// Pure parts of the Alchemy usage reader (account list parsing, summary mapping), kept apart so they run under tsx
// tests. Server-side only. The access keys pass through here, so nothing in this file logs or returns one.

export type AlchemyAccount = { label: string; accessKey: string };

export type AlchemyUsageRow = {
  label: string;
  used: number | null;
  limit: number | null;
  remaining: number | null;
  percentUsed: number | null;
  limitUnit: string | null;
  monthToDate: number | null;
  monthToDateUnit: string | null;
  periodEnd: string | null;
  dataThrough: string | null;
  error: string | null;
};

/** "label=key,label2=key2". The label is up to the first "=", so a key may itself contain "=". Entries without a
 *  label or a key, and empty entries, are skipped. A repeated label keeps its first key (labels are the row identity);
 *  the warning names the label only, never a key. */
export function parseUsageAccounts(raw: string | undefined | null): AlchemyAccount[] {
  const out: AlchemyAccount[] = [];
  for (const entry of (raw ?? "").split(",")) {
    const i = entry.indexOf("=");
    if (i < 0) continue;
    const label = entry.slice(0, i).trim();
    const accessKey = entry.slice(i + 1).trim();
    if (!label || !accessKey) continue;
    if (out.some((a) => a.label === label)) {
      console.warn(`ALCHEMY_USAGE_ACCOUNTS: duplicate label "${label}" ignored`);
      continue;
    }
    out.push({ label, accessKey });
  }
  return out;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export function errorRow(label: string, error: string): AlchemyUsageRow {
  return { label, used: null, limit: null, remaining: null, percentUsed: null, limitUnit: null, monthToDate: null, monthToDateUnit: null, periodEnd: null, dataThrough: null, error };
}

/** Maps the body of GET /v1/usage/summary. usageLimit is absent when the account has no hard cap: limit stays null
 *  and monthToDate is still filled, so the strip can say "no cap set". */
export function mapUsageSummary(label: string, body: unknown): AlchemyUsageRow {
  const data = (body as { data?: Record<string, any> } | null)?.data;
  if (!data || typeof data !== "object") return errorRow(label, "Alchemy bad response");
  const lim = data.usageLimit && typeof data.usageLimit === "object" ? data.usageLimit : null;
  const used = lim ? num(lim.used) : null;
  const limit = lim ? num(lim.limit) : null;
  // From used and limit when both are there (one unit, no doubt about percent vs fraction); else what Alchemy says.
  const percentUsed = used !== null && limit !== null && limit > 0 ? (used / limit) * 100 : lim ? num(lim.percentUsed) : null;
  return {
    label,
    used,
    limit,
    remaining: lim ? num(lim.remaining) : null,
    percentUsed,
    limitUnit: lim ? str(lim.unit) : null,
    monthToDate: num(data.totals?.monthToDate?.amount),
    monthToDateUnit: str(data.totals?.monthToDate?.unit),
    periodEnd: str(data.billingPeriod?.endTime),
    dataThrough: str(data.freshness?.dataThrough),
    error: null,
  };
}
