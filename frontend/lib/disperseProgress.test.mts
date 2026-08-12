// Run: npx tsx lib/disperseProgress.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { disperseProgress } from "./disperseProgress.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

console.log("\nTHE REPORTED BUG: 36 recipients, batch 1 of 2 confirmed");
{
  // What the user saw: 30 arrived, 6 did not, and the UI said nothing about
  // a second batch. The button must now ask for it, in words.
  const p = disperseProgress({ batchIndex: 1, batchCount: 2, sentRecipients: 30, totalRecipients: 36, isBusy: false });
  check("button asks for the next batch", p.label === "Send batch 2 of 2", p.label);
  check("status names what already went out", p.status?.includes("30 of 36") === true, String(p.status));
  check("status names what is still waiting", p.status?.includes("6 recipients") === true, String(p.status));
  check("not reported as complete", !p.complete);
  check("a pending batch is signalled for styling", p.hasPendingBatch);
}

console.log("\nBefore anything is sent");
{
  const single = disperseProgress({ batchIndex: 0, batchCount: 1, sentRecipients: 0, totalRecipients: 12, isBusy: false });
  check("single batch keeps the plain label", single.label === "Disperse", single.label);
  check("single batch has no status line", single.status === null);
  check("single batch has nothing pending yet", !single.hasPendingBatch);

  const multi = disperseProgress({ batchIndex: 0, batchCount: 2, sentRecipients: 0, totalRecipients: 36, isBusy: false });
  check("multi batch warns up front", multi.label === "Disperse batch 1 of 2", multi.label);
  check("multi batch explains the split before signing", multi.status?.includes("2 transactions") === true, String(multi.status));
}

console.log("\nWhile a transaction is in flight");
{
  const p = disperseProgress({ batchIndex: 1, batchCount: 2, sentRecipients: 30, totalRecipients: 36, isBusy: true });
  check("busy label names the batch in flight", p.label === "Sending batch 2 of 2…", p.label);
  const single = disperseProgress({ batchIndex: 0, batchCount: 1, sentRecipients: 0, totalRecipients: 12, isBusy: true });
  check("single busy label stays simple", single.label === "Sending…", single.label);
}

console.log("\nEverything sent");
{
  const p = disperseProgress({ batchIndex: 2, batchCount: 2, sentRecipients: 36, totalRecipients: 36, isBusy: false });
  check("reported complete", p.complete);
  check("no pending batch", !p.hasPendingBatch);
  check("status confirms the full count", p.status?.includes("36 of 36") === true, String(p.status));
}

console.log("\nThree batches — the middle one must not read as the last");
{
  const p = disperseProgress({ batchIndex: 1, batchCount: 3, sentRecipients: 30, totalRecipients: 70, isBusy: false });
  check("names batch 2 of 3", p.label === "Send batch 2 of 3", p.label);
  check("counts the 40 still waiting", p.status?.includes("40 recipients") === true, String(p.status));
}

console.log("\nNothing to send");
{
  const p = disperseProgress({ batchIndex: 0, batchCount: 0, sentRecipients: 0, totalRecipients: 0, isBusy: false });
  check("empty list is not 'complete'", !p.complete);
  check("empty list keeps the plain label", p.label === "Disperse", p.label);
  check("empty list has no status", p.status === null);
}

console.log("\nSingular wording");
{
  const p = disperseProgress({ batchIndex: 1, batchCount: 2, sentRecipients: 35, totalRecipients: 36, isBusy: false });
  check("one waiting recipient is not pluralised", p.status?.includes("1 recipient still") === true, String(p.status));
}

console.log(failures === 0 ? "\nAll disperse-progress checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
