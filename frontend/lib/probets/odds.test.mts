// Run: npx tsx lib/probets/odds.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { computeOdds, settleMarket, roundSettlementToGwei, roundEth, weiToEth, PLATFORM_FEE_BPS } from "./odds.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) < tol;

console.log("\nOdds come from the pool split");
{
  // 700 on home, 300 on away. Home is the 70% favourite.
  const odds = computeOdds([
    { outcomeId: 1, label: "Home", stakeEth: 700 },
    { outcomeId: 2, label: "Away", stakeEth: 300 },
  ]);
  const home = odds[0], away = odds[1];
  check("favourite's implied probability is its pool share", near(home.impliedProbability, 0.7));
  check("underdog's is the rest", near(away.impliedProbability, 0.3));
  check("probabilities sum to 1", near(home.impliedProbability + away.impliedProbability, 1));
  check("favourite pays 1000/700", near(home.decimalOdds!, 1000 / 700));
  check("underdog pays 1000/300", near(away.decimalOdds!, 1000 / 300));
  check("favourite shows as a negative American price", home.americanOdds! < 0, String(home.americanOdds));
  check("underdog shows as a positive one", away.americanOdds! > 0, String(away.americanOdds));
}

console.log("\nA one-sided pool has no odds, and says so");
{
  const odds = computeOdds([
    { outcomeId: 1, label: "Home", stakeEth: 500 },
    { outcomeId: 2, label: "Away", stakeEth: 0 },
  ]);
  check("the only backed side has no return", odds[0].decimalOdds === null);
  check("nor a payout figure", odds[0].payoutPer100 === null);
  check("the empty side has none either", odds[1].decimalOdds === null);
  check("an empty market is all nulls", computeOdds([
    { outcomeId: 1, label: "H", stakeEth: 0 },
    { outcomeId: 2, label: "A", stakeEth: 0 },
  ]).every((o) => o.decimalOdds === null));
}

console.log("\nThe quoted payout is net of the 10% fee on profit");
{
  const odds = computeOdds([
    { outcomeId: 1, label: "Home", stakeEth: 500 },
    { outcomeId: 2, label: "Away", stakeEth: 500 },
  ]);
  // Even pool: 100 wins 100 profit, minus 10% = 90 profit, 190 back.
  check("even money returns 190 per 100", near(odds[0].payoutPer100!, 190), String(odds[0].payoutPer100));
}

console.log("\nSettlement splits the whole pool among winners");
{
  const bets = [
    { betId: 1, outcomeId: 1, stakeEth: 300 },
    { betId: 2, outcomeId: 1, stakeEth: 100 },
    { betId: 3, outcomeId: 2, stakeEth: 600 },
  ];
  const s = settleMarket(bets, 1);
  check("pool is the sum of every stake", s.totalPoolEth === 1000);
  check("only winners are paid", s.payouts.length === 2);

  // Winner 1: 75% of the pool = 750 gross, profit 450, fee 45, payout 705.
  const w1 = s.payouts.find((p) => p.betId === 1)!;
  check("large winner's fee is 10% of profit", near(w1.feeEth, 45), String(w1.feeEth));
  check("large winner's payout is gross minus fee", near(w1.payoutEth, 705), String(w1.payoutEth));

  // Winner 2: 25% = 250 gross, profit 150, fee 15, payout 235.
  const w2 = s.payouts.find((p) => p.betId === 2)!;
  check("small winner scales pro-rata", near(w2.payoutEth, 235), String(w2.payoutEth));

  check("fees total the sum of the parts", near(s.totalFeeEth, 60));
  const paid = s.payouts.reduce((sum, p) => sum + p.payoutEth, 0);
  check("payouts plus fees equal the pool exactly", near(paid + s.totalFeeEth, s.totalPoolEth), `${paid} + ${s.totalFeeEth}`);
  check("the platform only ever takes the fee", near(s.totalFeeEth, (1000 - 400) * (PLATFORM_FEE_BPS / 10000)));
}

console.log("\nNobody backed the winner: everything is returned");
{
  const bets = [
    { betId: 1, outcomeId: 1, stakeEth: 200 },
    { betId: 2, outcomeId: 1, stakeEth: 300 },
  ];
  const s = settleMarket(bets, 2); // outcome 2 won; nobody was on it
  check("flagged as a refund", s.refunded);
  check("every bet is refunded, not just winners", s.payouts.length === 2);
  check("each gets exactly its stake back", s.payouts.every((p) => p.payoutEth === p.stakeEth));
  check("no fee is taken on a refund", s.totalFeeEth === 0);
}

console.log("\nEveryone on the winning side: stakes back, no fee");
{
  const bets = [
    { betId: 1, outcomeId: 1, stakeEth: 100 },
    { betId: 2, outcomeId: 1, stakeEth: 100 },
  ];
  const s = settleMarket(bets, 1);
  check("no profit exists", s.totalFeeEth === 0);
  check("each gets its own stake back", s.payouts.every((p) => near(p.payoutEth, p.stakeEth)));
  check("not marked as a refund — the winner did win", !s.refunded);
}

console.log("\nThe platform can never lose on a result");
{
  // Whichever way this lands, payouts + fee equal the pool exactly.
  const bets = [
    { betId: 1, outcomeId: 1, stakeEth: 950 },
    { betId: 2, outcomeId: 2, stakeEth: 50 },
  ];
  for (const winner of [1, 2]) {
    const s = settleMarket(bets, winner);
    const paid = s.payouts.reduce((sum, p) => sum + p.payoutEth, 0);
    check(`outcome ${winner}: pool is fully accounted for`, near(paid + s.totalFeeEth, 1000), `${paid} + ${s.totalFeeEth}`);
    check(`outcome ${winner}: platform never pays in`, paid <= s.totalPoolEth);
  }
}

console.log("\nA three-way market");
{
  const odds = computeOdds([
    { outcomeId: 1, label: "A", stakeEth: 200 },
    { outcomeId: 2, label: "B", stakeEth: 300 },
    { outcomeId: 3, label: "C", stakeEth: 500 },
  ]);
  check("probabilities still sum to 1", near(odds.reduce((s, o) => s + o.impliedProbability, 0), 1));
  check("longest shot pays the most", odds[0].decimalOdds! > odds[2].decimalOdds!);

  const s = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeEth: 200 },
      { betId: 2, outcomeId: 2, stakeEth: 300 },
      { betId: 3, outcomeId: 3, stakeEth: 500 },
    ],
    1
  );
  // Sole winner: 1000 gross, profit 800, fee 80, payout 920.
  check("sole winner takes the pool less the fee", near(s.payouts[0].payoutEth, 920), String(s.payouts[0].payoutEth));
}

console.log("\nA boosted stake takes a bigger slice of the SAME pot");
{
  // Two identical 100 winners, one boosted 1.5x, plus 200 that lost.
  const bets = [
    { betId: 1, outcomeId: 1, stakeEth: 100, weightMultiplier: 1.5 },
    { betId: 2, outcomeId: 1, stakeEth: 100 },
    { betId: 3, outcomeId: 2, stakeEth: 200 },
  ];
  const s = settleMarket(bets, 1);
  const boosted = s.payouts.find((p) => p.betId === 1)!;
  const plain = s.payouts.find((p) => p.betId === 2)!;

  check("the pot is unchanged by the boost", s.totalPoolEth === 400);
  check("the boosted bet is paid more", boosted.payoutEth > plain.payoutEth);
  // Weights 150 and 100 of 250: gross 240 and 160, profit 140/60, fee 14/6.
  check("boosted gets 150/250 of the pot", near(boosted.payoutEth, 240 - 14), String(boosted.payoutEth));
  check("plain gets 100/250", near(plain.payoutEth, 160 - 6), String(plain.payoutEth));

  const paid = s.payouts.reduce((sum, p) => sum + p.payoutEth, 0);
  check("payouts plus fees still equal the pot exactly", near(paid + s.totalFeeEth, 400), `${paid} + ${s.totalFeeEth}`);
  check("the platform still never pays in", paid <= s.totalPoolEth);

  // The point the UI has to make: the extra comes out of the other winner.
  const unboosted = settleMarket(
    bets.map((b) => ({ ...b, weightMultiplier: 1 })),
    1
  );
  const plainWithout = unboosted.payouts.find((p) => p.betId === 2)!;
  check("the other winner is paid LESS than they would be with no boost", plain.payoutEth < plainWithout.payoutEth);
}

console.log("\nA boost on every winner changes nothing");
{
  // If everyone on the winning side is boosted equally, the weights cancel —
  // a boost is only ever relative.
  const boosted = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeEth: 300, weightMultiplier: 1.5 },
      { betId: 2, outcomeId: 1, stakeEth: 100, weightMultiplier: 1.5 },
      { betId: 3, outcomeId: 2, stakeEth: 600 },
    ],
    1
  );
  const plain = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeEth: 300 },
      { betId: 2, outcomeId: 1, stakeEth: 100 },
      { betId: 3, outcomeId: 2, stakeEth: 600 },
    ],
    1
  );
  check(
    "identical payouts when the boost is universal",
    boosted.payouts.every((p, i) => near(p.payoutEth, plain.payouts[i].payoutEth))
  );
}

console.log("\nA boosted bet on a losing side is still a losing bet");
{
  const s = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeEth: 500, weightMultiplier: 1.5 },
      { betId: 2, outcomeId: 2, stakeEth: 500 },
    ],
    2
  );
  check("the boost buys nothing on the wrong outcome", s.payouts.length === 1 && s.payouts[0].betId === 2);
}

console.log("\nRounding to gwei doesn't lose or invent money");
{
  // Three winners dividing a pool that doesn't split evenly: the residue
  // correction ensures the sum of payouts + fees matches the pool exactly.
  const bets = [
    { betId: 1, outcomeId: 1, stakeEth: 0.333333333 },
    { betId: 2, outcomeId: 1, stakeEth: 0.333333333 },
    { betId: 3, outcomeId: 1, stakeEth: 0.333333334 },
    { betId: 4, outcomeId: 2, stakeEth: 1 },
  ];
  const s = settleMarket(bets, 1);
  const g = roundSettlementToGwei(s);
  const units = (x: number) => Math.round(x * 1e9);
  const isWholeGwei = (x: number) => {
    const inGwei = x * 1e9;
    return Math.abs(inGwei - Math.round(inGwei)) < 1e-6 && Math.round(inGwei) / 1e9 === x;
  };

  check("every payout is whole gwei", g.every((p) => isWholeGwei(p.payoutEth)));
  check("every fee is whole gwei", g.every((p) => isWholeGwei(p.feeEth)));
  const total = g.reduce((sum, p) => sum + units(p.payoutEth) + units(p.feeEth), 0);
  check("payouts plus fees equal the pool to the gwei", total === units(s.totalPoolEth), `${total} vs ${units(s.totalPoolEth)}`);
  check("nobody is paid more than the pool", g.every((p) => p.payoutEth <= s.totalPoolEth));

  // Unequal boosted winners (1.3x, 1.2x, 1.1667x) on a pool that leaves a
  // 2-gwei residue after rounding: the correction forces payouts + fees to
  // equal the pool exactly.
  const boosted = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeEth: 0.15, weightMultiplier: 1.3 },
      { betId: 2, outcomeId: 1, stakeEth: 0.25, weightMultiplier: 1.2 },
      { betId: 3, outcomeId: 1, stakeEth: 0.1, weightMultiplier: 1.1667 },
      { betId: 4, outcomeId: 2, stakeEth: 0.5 },
    ],
    1
  );
  const boostedG = roundSettlementToGwei(boosted);
  const boostedTotal = boostedG.reduce((sum, p) => sum + units(p.payoutEth) + units(p.feeEth), 0);
  check("boosted winners with non-zero residue still reconcile exactly", boostedTotal === units(boosted.totalPoolEth), `${boostedTotal} vs ${units(boosted.totalPoolEth)}`);
  check("every boosted payout is whole gwei", boostedG.every((p) => isWholeGwei(p.payoutEth)));

  // A lone winner with an odd pool: the residue has nowhere else to go.
  const solo = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeEth: 0.010000001 },
      { betId: 2, outcomeId: 2, stakeEth: 0.000000007 },
    ],
    1
  );
  const soloG = roundSettlementToGwei(solo);
  const soloTotal = soloG.reduce((sum, p) => sum + units(p.payoutEth) + units(p.feeEth), 0);
  check("single winner still reconciles exactly", soloTotal === units(solo.totalPoolEth), `${soloTotal} vs ${units(solo.totalPoolEth)}`);

  check("an empty settlement rounds to nothing", roundSettlementToGwei(settleMarket([], 1)).length === 0);

  // Three equal winners on a pool that doesn't divide evenly in gwei: the
  // residue correction ensures the sum equals the pool exactly.
  const threeEqual = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeEth: 0.1 },
      { betId: 2, outcomeId: 1, stakeEth: 0.1 },
      { betId: 3, outcomeId: 1, stakeEth: 0.1 },
      { betId: 4, outcomeId: 2, stakeEth: 0.7 },
    ],
    1
  );
  const threeG = roundSettlementToGwei(threeEqual);
  const threeTotal = threeG.reduce((sum, p) => sum + units(p.payoutEth) + units(p.feeEth), 0);
  check(
    "three equal winners reconcile exactly despite odd residue",
    threeTotal === units(threeEqual.totalPoolEth),
    `${threeTotal} vs ${units(threeEqual.totalPoolEth)}`
  );
}

console.log("\nETH amounts");
{
  check("roundEth keeps nine decimals", roundEth(0.1234567894) === 0.123456789, String(roundEth(0.1234567894)));
  check("weiToEth truncates to whole gwei", weiToEth(123456789987654321n) === 0.123456789, String(weiToEth(123456789987654321n)));
  check("weiToEth of one ETH is exactly one", weiToEth(10n ** 18n) === 1);
  check("weiToEth never rounds up", weiToEth(999999999n) === 0);
}

console.log(failures === 0 ? "\nAll odds checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
