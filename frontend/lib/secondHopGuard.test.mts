// Run: npx tsx lib/secondHopGuard.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { checkSecondHop, describeSecondHopBlock } from "./secondHopGuard.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const WALLET_A = "0xAAaAaA00000000000000000000000000000000aA"; // received the bridged ETH
const WALLET_B = "0xBbBbBB00000000000000000000000000000000bB"; // connected later, has its OWN eth
const ONE = 10n ** 18n;

console.log("\nTHE REPORTED BUG: bridge landed in A, user now connected as B");
{
  // B holds 5 ETH of its own — pre-fix this swap would have gone through,
  // spending B's money while A still held the bridged funds.
  const r = checkSecondHop(WALLET_A, WALLET_B, ONE, 5n * ONE);
  check("blocked despite B having ample balance", !r.ok);
  check("blocked specifically for wallet mismatch", !r.ok && r.reason === "wallet-mismatch");
  const msg = describeSecondHopBlock(r) ?? "";
  check("message names BOTH wallets (shortened)", msg.includes("0xAAaA") && msg.includes("0xBbBb"), msg);
}

console.log("\nHappy path: same wallet, funds present");
check("allowed", checkSecondHop(WALLET_A, WALLET_A, ONE, 2n * ONE).ok);
check("allowed when balance exactly equals amount", checkSecondHop(WALLET_A, WALLET_A, ONE, ONE).ok);

console.log("\nRight wallet, bridge not settled yet");
{
  const r = checkSecondHop(WALLET_A, WALLET_A, ONE, ONE - 1n);
  check("blocked", !r.ok);
  check("blocked for insufficient balance", !r.ok && r.reason === "insufficient-balance");
}

console.log("\nCase-insensitive address comparison (checksum vs lowercase)");
check("same wallet in different casing is allowed", checkSecondHop(WALLET_A.toLowerCase(), WALLET_A.toUpperCase(), ONE, ONE).ok);

console.log("\nNot a post-bridge swap at all");
check("ordinary same-chain swap is untouched", checkSecondHop(null, WALLET_B, ONE, 0n).ok);
check("undefined recipient is untouched", checkSecondHop(undefined, WALLET_B, 999n * ONE, 0n).ok);

console.log("\nNo wallet connected");
{
  const r = checkSecondHop(WALLET_A, null, ONE, 0n);
  check("blocked", !r.ok && r.reason === "no-wallet");
}

console.log(failures === 0 ? "\nAll guard cases passed.\n" : `\n${failures} FAILING\n`);
process.exit(failures === 0 ? 0 : 1);
