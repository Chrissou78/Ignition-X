// Run: npx tsx lib/home/boardParams.test.mts
import { DEFAULT_BOARD_PARAMS, parseBoardParams, serializeBoardParams, hasActiveFilters, clearFilters, type BoardParams } from "./boardParams.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

check("empty query is the default", JSON.stringify(parseBoardParams(new URLSearchParams(""))) === JSON.stringify(DEFAULT_BOARD_PARAMS));
check("default serializes to empty", serializeBoardParams(DEFAULT_BOARD_PARAMS) === "");

const p: BoardParams = { ...DEFAULT_BOARD_PARAMS, tab: "new", sort: "burned", pair: "USDG", fee: "burn", tax: "taxed", mc: "10k-100k", age: "7d", q: "cat", view: "table" };
const s = serializeBoardParams(p);
check("round trip", JSON.stringify(parseBoardParams(new URLSearchParams(s))) === JSON.stringify(p), s);
check("only non-defaults written", serializeBoardParams({ ...DEFAULT_BOARD_PARAMS, fee: "creator" }) === "fee=creator");

const bad = parseBoardParams(new URLSearchParams("tab=x&sort=y&fee=z&tax=q&mc=w&age=v&view=u"));
check("unknown values fall back to defaults", JSON.stringify(bad) === JSON.stringify(DEFAULT_BOARD_PARAMS), JSON.stringify(bad));
check("pair is free text but trimmed, empty means any", parseBoardParams(new URLSearchParams("pair=%20")).pair === "any");
check("search is kept as typed (not trimmed)", parseBoardParams(new URLSearchParams("q=%20dog%20")).q === " dog ");
const spaced: BoardParams = { ...DEFAULT_BOARD_PARAMS, q: "tro x" };
check("search with an inner space survives a round trip", parseBoardParams(new URLSearchParams(serializeBoardParams(spaced))).q === "tro x", serializeBoardParams(spaced));
const trailing: BoardParams = { ...DEFAULT_BOARD_PARAMS, q: "tro " };
check("search with a trailing space survives a round trip", parseBoardParams(new URLSearchParams(serializeBoardParams(trailing))).q === "tro ");

const busy: BoardParams = { tab: "new", sort: "burned", pair: "USDG", fee: "burn", tax: "taxed", mc: "gt100k", age: "7d", q: "cat", view: "table" };
const cleared = clearFilters(busy);
check("clearFilters keeps tab, sort and view", cleared.tab === "new" && cleared.sort === "burned" && cleared.view === "table");
check("clearFilters resets filters and search", cleared.pair === "any" && cleared.fee === "any" && cleared.tax === "any" && cleared.mc === "any" && cleared.age === "any" && cleared.q === "" && !hasActiveFilters(cleared));

check("no filters on default", !hasActiveFilters(DEFAULT_BOARD_PARAMS));
check("tab and sort are not filters", !hasActiveFilters({ ...DEFAULT_BOARD_PARAMS, tab: "new", sort: "age", view: "table" }));
check("a pair is a filter", hasActiveFilters({ ...DEFAULT_BOARD_PARAMS, pair: "ETH" }));
check("search is a filter", hasActiveFilters({ ...DEFAULT_BOARD_PARAMS, q: "x" }));

if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("boardParams: all ok");
