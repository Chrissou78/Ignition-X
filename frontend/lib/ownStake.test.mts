// Run: npx tsx lib/ownStake.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { nextOwnStake, patchOwnStakePositions, retireStakeEntries, stakeEntriesCaughtUp, OWN_STAKE_TTL_MS, type OwnStakePosition } from "./ownStake.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const ME = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const OTHER = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc";
const TOKEN = "0x58756a412fDa97A5E099A636a4a27C658a28a88D";
const row = (balance: number, staked: number) => ({ launch_id: "7", token_address: TOKEN, name: "T", symbol: "T", balance, staked });
const now = 5_000_000;
const pos = (balance: number, staked: number, txHash = "0xAA", blockNumber = "300"): OwnStakePosition => ({ wallet: ME, balance, staked, at: now, txHash, blockNumber });
const own = { [TOKEN.toLowerCase()]: pos(400, 600) };

console.log("\npatchOwnStakePositions");
{
  const rows = [row(1000, 0), { ...row(5, 0), token_address: "0x0000000000000000000000000000000000000001" }];
  const p = patchOwnStakePositions(rows, own, ME, now);
  check("just staked 600: row shows 400 + 600 staked", p[0].balance === 400 && p[0].staked === 600);
  check("other projects untouched", p[1] === rows[1]);
  check("other fields kept", p[0].launch_id === "7" && p[0].symbol === "T");
  check("not for another wallet", patchOwnStakePositions(rows, own, OTHER, now) === rows);
  check("not without a wallet", patchOwnStakePositions(rows, own, undefined, now) === rows);
  check("wallet match ignores case", patchOwnStakePositions(rows, own, ME.toLowerCase(), now)[0].staked === 600);
  check("token match ignores case", patchOwnStakePositions([{ ...rows[0], token_address: TOKEN.toLowerCase() }], own, ME, now)[0].staked === 600);
  const caughtUp = [row(400, 600)];
  check("indexed row agrees: indexed row returned as is", patchOwnStakePositions(caughtUp, own, ME, now) === caughtUp);
  check("float noise from the /1e18 division still counts as agreeing", patchOwnStakePositions([row(400.0000000001, 600)], own, ME, now)[0].balance === 400.0000000001);
  check("half indexed (balance moved, stake not yet): overlay still applies", patchOwnStakePositions([row(400, 0)], own, ME, now)[0].staked === 600);
  check("expired after the TTL", patchOwnStakePositions(rows, own, ME, now + OWN_STAKE_TTL_MS + 1) === rows);
}

console.log("\nstake overlay: stale read, later action, retirement");
{
  const key = TOKEN.toLowerCase();
  // Indexed before the stake: 1000 in the wallet, 0 staked. A stale read (from before the stake) equals it.
  const before = [row(1000, 0)];
  const stale = { [key]: pos(1000, 0) };
  check("a stale read equal to the indexed row is caught up at once", stakeEntriesCaughtUp(before, stale, ME).join() === key);
  const retired = retireStakeEntries(stale, [key]);
  check("retired", retired[key].retired === true);
  // The indexer then writes the real figures: the retired stale entry must not overwrite them.
  const after = [row(400, 600)];
  check("once retired, the correct indexed numbers stand", patchOwnStakePositions(after, retired, ME, now) === after);
  check("(without retirement the stale read would have overwritten them)", patchOwnStakePositions(after, stale, ME, now)[0].staked === 0);
  check("retiring again changes nothing", retireStakeEntries(retired, [key]) === retired);
  check("a retired entry is not reported again", stakeEntriesCaughtUp(before, retired, ME).length === 0);
  check("not caught up for another wallet", stakeEntriesCaughtUp(before, stale, OTHER).length === 0);
  check("half indexed is not caught up", stakeEntriesCaughtUp([row(400, 0)], own, ME).length === 0);
  // A later action replaces the entry; an earlier or the same one never does.
  const first = pos(400, 600, "0xAA", "300");
  const second = pos(100, 900, "0xBB", "310");
  check("a later action overwrites", nextOwnStake(first, second) === second);
  check("an earlier action's late read does not overwrite a later one", nextOwnStake(second, first) === second);
  const firstRetired = { ...first, retired: true };
  check("the same action recorded again keeps the retired entry", nextOwnStake(firstRetired, { ...first, txHash: "0xaa" }) === firstRetired);
  check("a later action after a retirement applies", patchOwnStakePositions(after, { [key]: nextOwnStake(firstRetired, second) }, ME, now)[0].staked === 900);
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
