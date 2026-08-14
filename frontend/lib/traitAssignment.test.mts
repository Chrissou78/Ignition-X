// Run: npx tsx lib/traitAssignment.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { assignTraits, combinationCount, expectedCounts, TraitDefinition } from "./traitAssignment.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const BACKGROUND: TraitDefinition = {
  name: "Background",
  values: [
    { value: "Red", weight: 65 },
    { value: "Blue", weight: 30 },
    { value: "Gold", weight: 5 },
  ],
};
const HAT: TraitDefinition = {
  name: "Hat",
  values: [
    { value: "Cap", weight: 1 },
    { value: "Crown", weight: 1 },
  ],
};

console.log("\nEvery token gets every trait");
{
  const out = assignTraits([BACKGROUND, HAT], 50);
  check("one entry per token", out.length === 50);
  check("every token has both traits", out.every((t) => t.attributes.length === 2));
  check("trait names are preserved", out[0].attributes.map((a) => a.trait_type).join(",") === "Background,Hat");
  const allValues = new Set(out.flatMap((t) => t.attributes.map((a) => a.value)));
  check("only declared values appear", [...allValues].every((v) => ["Red", "Blue", "Gold", "Cap", "Crown"].includes(v)));
}

console.log("\nWeights actually bias the draw");
{
  // 2000 tokens is enough that a 65/30/5 split cannot pass by luck.
  const out = assignTraits([BACKGROUND], 2000, 42);
  const counts: Record<string, number> = { Red: 0, Blue: 0, Gold: 0 };
  for (const t of out) counts[t.attributes[0].value]++;
  check("Red is the most common", counts.Red > counts.Blue && counts.Blue > counts.Gold, JSON.stringify(counts));
  check("Red lands near 65%", Math.abs(counts.Red / 2000 - 0.65) < 0.05, String(counts.Red / 2000));
  check("Gold lands near 5%", Math.abs(counts.Gold / 2000 - 0.05) < 0.03, String(counts.Gold / 2000));
  check("every value appears at least once", counts.Red > 0 && counts.Blue > 0 && counts.Gold > 0);
}

console.log("\nSame seed, same collection");
{
  const a = assignTraits([BACKGROUND, HAT], 30, 7);
  const b = assignTraits([BACKGROUND, HAT], 30, 7);
  const c = assignTraits([BACKGROUND, HAT], 30, 8);
  check("identical seeds produce identical output", JSON.stringify(a) === JSON.stringify(b));
  check("a different seed produces different output", JSON.stringify(a) !== JSON.stringify(c));
}

console.log("\nDuplicate combinations are avoided when the space allows");
{
  // 3 backgrounds x 2 hats = 6 combinations, 6 tokens — all must be distinct.
  const out = assignTraits([BACKGROUND, HAT], 6, 3);
  const keys = out.map((t) => t.attributes.map((a) => `${a.trait_type}=${a.value}`).join("|"));
  check("6 tokens over 6 combinations are all unique", new Set(keys).size === 6, JSON.stringify(keys));
}

console.log("\nMore tokens than combinations still completes");
{
  // Only 6 combinations available but 20 tokens wanted — duplicates are
  // unavoidable and must not cause a hang or a short result.
  const out = assignTraits([BACKGROUND, HAT], 20, 5);
  check("still returns one entry per token", out.length === 20);
  check("every entry is fully populated", out.every((t) => t.attributes.length === 2));
}

console.log("\nA roomy space gets uniqueness AND weights");
{
  const wide = [
    { name: "A", values: [{ value: "a1", weight: 1 }, { value: "a2", weight: 1 }, { value: "a3", weight: 1 }, { value: "a4", weight: 1 }] },
    { name: "B", values: [{ value: "b1", weight: 1 }, { value: "b2", weight: 1 }, { value: "b3", weight: 1 }, { value: "b4", weight: 1 }] },
    { name: "C", values: [{ value: "c1", weight: 1 }, { value: "c2", weight: 1 }, { value: "c3", weight: 1 }, { value: "c4", weight: 1 }] },
  ];
  check("space is much larger than supply", combinationCount(wide) === 64);
  const out = assignTraits(wide, 20, 3);
  const keys = out.map((t) => t.attributes.map((a) => `${a.trait_type}=${a.value}`).join("|"));
  check("20 tokens over 64 combinations are all unique", new Set(keys).size === 20, `${new Set(keys).size} unique`);
}

console.log("\nWhen the supply exceeds the space, declared weights hold exactly");
{
  // 600 tokens over 6 combinations: uniqueness is impossible, so nothing
  // distorts the draw and Gold must land on its declared 5%.
  const out = assignTraits([BACKGROUND, HAT], 600, 9);
  const golds = out.filter((t) => t.attributes.some((a) => a.value === "Gold")).length;
  check("Gold stays near the declared 5%", Math.abs(golds / 600 - 0.05) < 0.03, String(golds / 600));
  check("all 600 tokens are produced", out.length === 600);
}

console.log("\nCombination counting drives the UI's warning");
{
  check("3 x 2 = 6", combinationCount([BACKGROUND, HAT]) === 6);
  check("no traits means no combinations", combinationCount([]) === 0);
  check("a single trait counts its values", combinationCount([BACKGROUND]) === 3);
}

console.log("\nRarity preview maths");
{
  const rows = expectedCounts(BACKGROUND, 1000);
  const gold = rows.find((r) => r.value === "Gold")!;
  check("Gold shows as 5%", Math.abs(gold.pct - 5) < 0.001, String(gold.pct));
  check("Gold expects 50 of 1000", gold.expected === 50, String(gold.expected));
  check("percentages sum to 100", Math.abs(rows.reduce((s, r) => s + r.pct, 0) - 100) < 0.001);

  const even = expectedCounts(HAT, 100);
  check("equal weights split evenly", even.every((r) => Math.abs(r.pct - 50) < 0.001));
}

console.log("\nDegenerate input does not throw");
{
  check("no traits yields empty attribute sets", assignTraits([], 5).every((t) => t.attributes.length === 0));
  check("zero supply yields nothing", assignTraits([BACKGROUND], 0).length === 0);
  check("a trait with a blank name is skipped", assignTraits([{ name: "  ", values: [{ value: "x", weight: 1 }] }], 3).every((t) => t.attributes.length === 0));
  check("a trait with no values is skipped", assignTraits([{ name: "Empty", values: [] }], 3).every((t) => t.attributes.length === 0));

  // All-zero weights must still produce a value rather than dividing by zero.
  const zeroed = assignTraits([{ name: "Z", values: [{ value: "a", weight: 0 }, { value: "b", weight: 0 }] }], 10, 11);
  check("all-zero weights still assign a value", zeroed.every((t) => ["a", "b"].includes(t.attributes[0].value)));
}

console.log(failures === 0 ? "\nAll trait-assignment checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
