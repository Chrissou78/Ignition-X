// Run: npx tsx lib/chainOrder.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { compareTradesDesc, compareTradesAsc, tradeOrderValue, compareChainRowsDesc, OrderedTrade, ChainRow } from "./chainOrder.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const t = (blockNumber: string | null, logIndex: number | null, timestamp: string): OrderedTrade =>
  ({ blockNumber, logIndex, timestamp });

console.log("\nTHE REPORTED BUG: same-second trades from DIFFERENT blocks");
{
  // Straight from live data (launch 12): both trades carry the identical
  // block timestamp, but 33818286 came SEVEN blocks after 33818279. Sorting
  // on the timestamp alone left the older one on top.
  const older = t("33818279", 23, "2026-08-11T16:49:15+00:00");
  const newer = t("33818286", 53, "2026-08-11T16:49:15+00:00");

  const timestampOnly = [older, newer].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
  );
  check("timestamp-only sort leaves them in the wrong order (the bug)", timestampOnly[0] === older);

  const fixed = [older, newer].sort(compareTradesDesc);
  check("newest-first puts the later BLOCK on top", fixed[0] === newer);
  check("and the earlier block below it", fixed[1] === older);
}

console.log("\nSame block, same second — log index decides");
{
  // Live data (launch 11): one block, two trades, identical timestamp.
  const first = t("32915911", 17, "2026-08-10T15:44:31+00:00");
  const second = t("32915911", 22, "2026-08-10T15:44:31+00:00");
  const fixed = [first, second].sort(compareTradesDesc);
  check("higher log index sorts first", fixed[0] === second);
  check("lower log index sorts second", fixed[1] === first);
}

console.log("\nA whole tied second stays in exact chain order");
{
  const rows = [
    t("100", 5, "2026-08-11T10:00:00+00:00"),
    t("101", 1, "2026-08-11T10:00:00+00:00"),
    t("100", 9, "2026-08-11T10:00:00+00:00"),
    t("102", 0, "2026-08-11T10:00:00+00:00"),
    t("100", 2, "2026-08-11T10:00:00+00:00"),
  ];
  const sorted = [...rows].sort(compareTradesDesc);
  const seen = sorted.map((r) => `${r.blockNumber}/${r.logIndex}`).join(" ");
  check("descends by block then log index", seen === "102/0 101/1 100/9 100/5 100/2", seen);

  const asc = [...rows].sort(compareTradesAsc);
  check("ascending is the exact reverse", asc.map((r) => `${r.blockNumber}/${r.logIndex}`).join(" ") === "100/2 100/5 100/9 101/1 102/0");
}

console.log("\nDifferent seconds still order by time, not just by block");
{
  const yesterday = t("50", 0, "2026-08-10T10:00:00+00:00");
  const today = t("900", 0, "2026-08-11T10:00:00+00:00");
  check("later block (later day) first", [yesterday, today].sort(compareTradesDesc)[0] === today);
}

console.log("\nBlock numbers past 2^53 (bigint, not float)");
{
  // Number() would silently round these together; BigInt must not.
  const a = t("9007199254740993", 0, "2026-08-11T10:00:00+00:00");
  const b = t("9007199254740992", 0, "2026-08-11T10:00:00+00:00");
  check("distinguishes blocks beyond Number.MAX_SAFE_INTEGER", [b, a].sort(compareTradesDesc)[0] === a);
}

console.log("\nRows missing block data (older cache entries, realtime payloads)");
{
  const withBlock = t("100", 0, "2026-08-11T10:00:05+00:00");
  const noBlock = t(null, null, "2026-08-11T10:00:09+00:00");
  const sorted = [withBlock, noBlock].sort(compareTradesDesc);
  check("falls back to timestamp instead of throwing", sorted[0] === noBlock);
  check("a garbage block number doesn't throw", (() => {
    try { compareTradesDesc(t("not-a-number", 0, "2026-08-11T10:00:00+00:00"), withBlock); return true; } catch { return false; }
  })());
  check("an unparseable timestamp doesn't produce NaN ordering",
    compareTradesDesc(t(null, null, "nonsense"), t(null, null, "also nonsense")) === 0);
}

console.log("\ntradeOrderValue stays monotonic with the comparator");
{
  const rows = [
    t("100", 5, "2026-08-11T10:00:00+00:00"),
    t("101", 1, "2026-08-11T10:00:00+00:00"),
    t("100", 9, "2026-08-11T10:00:00+00:00"),
    t("100", 2, "2026-08-11T10:00:00+00:00"),
  ];
  const byValue = [...rows].sort((a, b) => tradeOrderValue(a) - tradeOrderValue(b));
  const byComparator = [...rows].sort(compareTradesAsc);
  check("column sort matches the canonical ascending order",
    byValue.map((r) => `${r.blockNumber}/${r.logIndex}`).join(" ") === byComparator.map((r) => `${r.blockNumber}/${r.logIndex}`).join(" "));
  check("log index never bleeds into the next block's range",
    tradeOrderValue(t("100", 99_999, "x")) < tradeOrderValue(t("101", 0, "x")));
}

console.log("\ncompareChainRowsDesc — raw DB rows from every event table");
{
  const row = (block_number: string | null, log_index: number | null, id: number | null, timestamp: string): ChainRow =>
    ({ block_number, log_index, id, timestamp });

  // nft_transfers / music_investments shape: block + log index.
  const a = row("500", 3, 10, "2026-08-11T10:00:00+00:00");
  const b = row("500", 9, 11, "2026-08-11T10:00:00+00:00");
  check("log index wins inside one block", [a, b].sort(compareChainRowsDesc)[0] === b);

  // launches / nft_listings / token_locks shape: block, no log index.
  const c = { block_number: "700", id: 4, timestamp: "2026-08-11T10:00:00+00:00" };
  const d = { block_number: "700", id: 9, timestamp: "2026-08-11T10:00:00+00:00" };
  check("row id breaks a tie when there is no log index", [c, d].sort(compareChainRowsDesc)[0] === d);

  const older = { block_number: "699", id: 99, timestamp: "2026-08-11T10:00:00+00:00" };
  check("a later block still beats a higher id", [older, c].sort(compareChainRowsDesc)[0] === c);

  // Rows selected before block_number was requested.
  const noBlockOld = { timestamp: "2026-08-11T09:00:00+00:00", id: 2 };
  const noBlockNew = { timestamp: "2026-08-11T11:00:00+00:00", id: 1 };
  check("falls back to timestamp with no block numbers", [noBlockOld, noBlockNew].sort(compareChainRowsDesc)[0] === noBlockNew);
  check("falls back to id when timestamps tie too",
    [{ timestamp: "2026-08-11T09:00:00+00:00", id: 2 }, { timestamp: "2026-08-11T09:00:00+00:00", id: 7 }]
      .sort(compareChainRowsDesc)[0].id === 7);

  check("blocks past 2^53 stay distinct here too",
    [row("9007199254740992", 0, 1, "x"), row("9007199254740993", 0, 2, "x")].sort(compareChainRowsDesc)[0].block_number === "9007199254740993");
  check("garbage block number doesn't throw", (() => {
    try { compareChainRowsDesc({ block_number: "oops" }, { block_number: "500" }); return true; } catch { return false; }
  })());
  check("two identical rows compare equal", compareChainRowsDesc(a, { ...a }) === 0);
}

console.log(failures === 0 ? "\nAll chain-order checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
