// The board's state (tab, sort, filters, view), kept in the page's query string so a filtered view can be shared
// and survives a reload. Only values that differ from the default are written. The search text is kept as typed
// (inner and edge spaces included); it is trimmed only where it is matched.
export type BoardTab = "trending" | "new" | "graduating" | "graduated" | "all";
export type BoardSort = "mc" | "age" | "bonding" | "change" | "burned";
export type FeeFilter = "any" | "stakers" | "creator" | "burn";
export type TaxFilter = "any" | "none" | "taxed";
export type McFilter = "any" | "lt10k" | "10k-100k" | "gt100k";
export type AgeFilter = "any" | "24h" | "7d" | "30d";
export type BoardView = "cards" | "table";

export interface BoardParams {
  tab: BoardTab;
  sort: BoardSort;
  /** "any", or a pair symbol as shown on the board (ETH, USDG, cbBTC, SPY, …). */
  pair: string;
  fee: FeeFilter;
  tax: TaxFilter;
  mc: McFilter;
  age: AgeFilter;
  q: string;
  view: BoardView;
}

export const DEFAULT_BOARD_PARAMS: BoardParams = {
  tab: "trending", sort: "mc", pair: "any", fee: "any", tax: "any", mc: "any", age: "any", q: "", view: "cards",
};

const TABS: readonly BoardTab[] = ["trending", "new", "graduating", "graduated", "all"];
const SORTS: readonly BoardSort[] = ["mc", "age", "bonding", "change", "burned"];
const FEES: readonly FeeFilter[] = ["any", "stakers", "creator", "burn"];
const TAXES: readonly TaxFilter[] = ["any", "none", "taxed"];
const MCS: readonly McFilter[] = ["any", "lt10k", "10k-100k", "gt100k"];
const AGES: readonly AgeFilter[] = ["any", "24h", "7d", "30d"];
const VIEWS: readonly BoardView[] = ["cards", "table"];

function pick<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function parseBoardParams(sp: URLSearchParams): BoardParams {
  const d = DEFAULT_BOARD_PARAMS;
  const pair = (sp.get("pair") ?? "").trim();
  return {
    tab: pick(sp.get("tab"), TABS, d.tab),
    sort: pick(sp.get("sort"), SORTS, d.sort),
    pair: pair === "" ? "any" : pair,
    fee: pick(sp.get("fee"), FEES, d.fee),
    tax: pick(sp.get("tax"), TAXES, d.tax),
    mc: pick(sp.get("mc"), MCS, d.mc),
    age: pick(sp.get("age"), AGES, d.age),
    q: sp.get("q") ?? "",
    view: pick(sp.get("view"), VIEWS, d.view),
  };
}

export function serializeBoardParams(p: BoardParams): string {
  const out = new URLSearchParams();
  (Object.keys(DEFAULT_BOARD_PARAMS) as (keyof BoardParams)[]).forEach((k) => {
    if (p[k] !== DEFAULT_BOARD_PARAMS[k]) out.set(k, String(p[k]));
  });
  return out.toString();
}

/** Resets the filters and the search, keeping the tab, the sort and the view. */
export function clearFilters(p: BoardParams): BoardParams {
  return { ...DEFAULT_BOARD_PARAMS, tab: p.tab, sort: p.sort, view: p.view };
}

export function hasActiveFilters(p: BoardParams): boolean {
  const d = DEFAULT_BOARD_PARAMS;
  return p.pair !== d.pair || p.fee !== d.fee || p.tax !== d.tax || p.mc !== d.mc || p.age !== d.age || p.q.trim() !== d.q;
}
