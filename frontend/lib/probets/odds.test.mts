// Run: npx tsx lib/probets/odds.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { computeOdds, settleMarket, roundSettlementToCents, PLATFORM_FEE_BPS } from "./odds.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) < tol;

console.log("\nOdds come from the pool split");
{
  // $700 on home, $300 on away. Home is the 70% favourite.
  const odds = computeOdds([
    { outcomeId: 1, label: "Home", stakeUsd: 700 },
    { outcomeId: 2, label: "Away", stakeUsd: 300 },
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
    { outcomeId: 1, label: "Home", stakeUsd: 500 },
    { outcomeId: 2, label: "Away", stakeUsd: 0 },
  ]);
  check("the only backed side has no return", odds[0].decimalOdds === null);
  check("nor a payout figure", odds[0].payoutPer100Usd === null);
  check("the empty side has none either", odds[1].decimalOdds === null);
  check("an empty market is all nulls", computeOdds([
    { outcomeId: 1, label: "H", stakeUsd: 0 },
    { outcomeId: 2, label: "A", stakeUsd: 0 },
  ]).every((o) => o.decimalOdds === null));
}

console.log("\nThe quoted payout is net of the 10% fee on profit");
{
  const odds = computeOdds([
    { outcomeId: 1, label: "Home", stakeUsd: 500 },
    { outcomeId: 2, label: "Away", stakeUsd: 500 },
  ]);
  // Even pool: $100 wins $100 profit, minus 10% = $90 profit, $190 back.
  check("even money returns 190 per 100", near(odds[0].payoutPer100Usd!, 190), String(odds[0].payoutPer100Usd));
}

console.log("\nSettlement splits the whole pool among winners");
{
  const bets = [
    { betId: 1, outcomeId: 1, stakeUsd: 300 },
    { betId: 2, outcomeId: 1, stakeUsd: 100 },
    { betId: 3, outcomeId: 2, stakeUsd: 600 },
  ];
  const s = settleMarket(bets, 1);
  check("pool is the sum of every stake", s.totalPoolUsd === 1000);
  check("only winners are paid", s.payouts.length === 2);

  // Winner 1: 75% of the pool = 750 gross, profit 450, fee 45, payout 705.
  const w1 = s.payouts.find((p) => p.betId === 1)!;
  check("large winner's fee is 10% of profit", near(w1.feeUsd, 45), String(w1.feeUsd));
  check("large winner's payout is gross minus fee", near(w1.payoutUsd, 705), String(w1.payoutUsd));

  // Winner 2: 25% = 250 gross, profit 150, fee 15, payout 235.
  const w2 = s.payouts.find((p) => p.betId === 2)!;
  check("small winner scales pro-rata", near(w2.payoutUsd, 235), String(w2.payoutUsd));

  check("fees total the sum of the parts", near(s.totalFeeUsd, 60));
  const paid = s.payouts.reduce((sum, p) => sum + p.payoutUsd, 0);
  check("payouts plus fees equal the pool exactly", near(paid + s.totalFeeUsd, s.totalPoolUsd), `${paid} + ${s.totalFeeUsd}`);
  check("the platform only ever takes the fee", near(s.totalFeeUsd, (1000 - 400) * (PLATFORM_FEE_BPS / 10000)));
}

console.log("\nNobody backed the winner: everything is returned");
{
  const bets = [
    { betId: 1, outcomeId: 1, stakeUsd: 200 },
    { betId: 2, outcomeId: 1, stakeUsd: 300 },
  ];
  const s = settleMarket(bets, 2); // outcome 2 won; nobody was on it
  check("flagged as a refund", s.refunded);
  check("every bet is refunded, not just winners", s.payouts.length === 2);
  check("each gets exactly its stake back", s.payouts.every((p) => p.payoutUsd === p.stakeUsd));
  check("no fee is taken on a refund", s.totalFeeUsd === 0);
}

console.log("\nEveryone on the winning side: stakes back, no fee");
{
  const bets = [
    { betId: 1, outcomeId: 1, stakeUsd: 100 },
    { betId: 2, outcomeId: 1, stakeUsd: 100 },
  ];
  const s = settleMarket(bets, 1);
  check("no profit exists", s.totalFeeUsd === 0);
  check("each gets its own stake back", s.payouts.every((p) => near(p.payoutUsd, p.stakeUsd)));
  check("not marked as a refund — the winner did win", !s.refunded);
}

console.log("\nThe platform can never lose on a result");
{
  // Whichever way this lands, payouts + fee equal the pool exactly.
  const bets = [
    { betId: 1, outcomeId: 1, stakeUsd: 950 },
    { betId: 2, outcomeId: 2, stakeUsd: 50 },
  ];
  for (const winner of [1, 2]) {
    const s = settleMarket(bets, winner);
    const paid = s.payouts.reduce((sum, p) => sum + p.payoutUsd, 0);
    check(`outcome ${winner}: pool is fully accounted for`, near(paid + s.totalFeeUsd, 1000), `${paid} + ${s.totalFeeUsd}`);
    check(`outcome ${winner}: platform never pays in`, paid <= s.totalPoolUsd);
  }
}

console.log("\nA three-way market");
{
  const odds = computeOdds([
    { outcomeId: 1, label: "A", stakeUsd: 200 },
    { outcomeId: 2, label: "B", stakeUsd: 300 },
    { outcomeId: 3, label: "C", stakeUsd: 500 },
  ]);
  check("probabilities still sum to 1", near(odds.reduce((s, o) => s + o.impliedProbability, 0), 1));
  check("longest shot pays the most", odds[0].decimalOdds! > odds[2].decimalOdds!);

  const s = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeUsd: 200 },
      { betId: 2, outcomeId: 2, stakeUsd: 300 },
      { betId: 3, outcomeId: 3, stakeUsd: 500 },
    ],
    1
  );
  // Sole winner: 1000 gross, profit 800, fee 80, payout 920.
  check("sole winner takes the pool less the fee", near(s.payouts[0].payoutUsd, 920), String(s.payouts[0].payoutUsd));
}

console.log("\nA boosted stake takes a bigger slice of the SAME pot");
{
  // Two identical $100 winners, one boosted 1.5x, plus $200 that lost.
  const bets = [
    { betId: 1, outcomeId: 1, stakeUsd: 100, weightMultiplier: 1.5 },
    { betId: 2, outcomeId: 1, stakeUsd: 100 },
    { betId: 3, outcomeId: 2, stakeUsd: 200 },
  ];
  const s = settleMarket(bets, 1);
  const boosted = s.payouts.find((p) => p.betId === 1)!;
  const plain = s.payouts.find((p) => p.betId === 2)!;

  check("the pot is unchanged by the boost", s.totalPoolUsd === 400);
  check("the boosted bet is paid more", boosted.payoutUsd > plain.payoutUsd);
  // Weights 150 and 100 of 250: gross 240 and 160, profit 140/60, fee 14/6.
  check("boosted gets 150/250 of the pot", near(boosted.payoutUsd, 240 - 14), String(boosted.payoutUsd));
  check("plain gets 100/250", near(plain.payoutUsd, 160 - 6), String(plain.payoutUsd));

  const paid = s.payouts.reduce((sum, p) => sum + p.payoutUsd, 0);
  check("payouts plus fees still equal the pot exactly", near(paid + s.totalFeeUsd, 400), `${paid} + ${s.totalFeeUsd}`);
  check("the platform still never pays in", paid <= s.totalPoolUsd);

  // The point the UI has to make: the extra comes out of the other winner.
  const unboosted = settleMarket(
    bets.map((b) => ({ ...b, weightMultiplier: 1 })),
    1
  );
  const plainWithout = unboosted.payouts.find((p) => p.betId === 2)!;
  check("the other winner is paid LESS than they would be with no boost", plain.payoutUsd < plainWithout.payoutUsd);
}

console.log("\nA boost on every winner changes nothing");
{
  // If everyone on the winning side is boosted equally, the weights cancel —
  // a boost is only ever relative.
  const boosted = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeUsd: 300, weightMultiplier: 1.5 },
      { betId: 2, outcomeId: 1, stakeUsd: 100, weightMultiplier: 1.5 },
      { betId: 3, outcomeId: 2, stakeUsd: 600 },
    ],
    1
  );
  const plain = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeUsd: 300 },
      { betId: 2, outcomeId: 1, stakeUsd: 100 },
      { betId: 3, outcomeId: 2, stakeUsd: 600 },
    ],
    1
  );
  check(
    "identical payouts when the boost is universal",
    boosted.payouts.every((p, i) => near(p.payoutUsd, plain.payouts[i].payoutUsd))
  );
}

console.log("\nA boosted bet on a losing side is still a losing bet");
{
  const s = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeUsd: 500, weightMultiplier: 1.5 },
      { betId: 2, outcomeId: 2, stakeUsd: 500 },
    ],
    2
  );
  check("the boost buys nothing on the wrong outcome", s.payouts.length === 1 && s.payouts[0].betId === 2);
}

console.log("\nRounding to cents doesn't lose or invent money");
{
  // Three-way split of an awkward pool: 1000/3 does not divide into cents.
  const bets = [
    { betId: 1, outcomeId: 1, stakeUsd: 33.33 },
    { betId: 2, outcomeId: 1, stakeUsd: 33.33 },
    { betId: 3, outcomeId: 1, stakeUsd: 33.34 },
    { betId: 4, outcomeId: 2, stakeUsd: 100 },
  ];
  const s = settleMarket(bets, 1);
  const cents = roundSettlementToCents(s);

  check("every figure is whole cents", cents.every((p) => Math.abs(p.payoutUsd * 100 - Math.round(p.payoutUsd * 100)) < 1e-6));
  const total = cents.reduce((sum, p) => sum + p.payoutUsd + p.feeUsd, 0);
  check("payouts plus fees still equal the pool to the cent", near(total, s.totalPoolUsd, 0.001), `${total} vs ${s.totalPoolUsd}`);
  check("nobody is paid more than the pool", cents.every((p) => p.payoutUsd <= s.totalPoolUsd));

  // A lone winner with an odd pool: the residue has nowhere else to go.
  const solo = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeUsd: 10.01 },
      { betId: 2, outcomeId: 2, stakeUsd: 0.07 },
    ],
    1
  );
  const soloCents = roundSettlementToCents(solo);
  const soloTotal = soloCents.reduce((sum, p) => sum + p.payoutUsd + p.feeUsd, 0);
  check("single winner still reconciles exactly", near(soloTotal, solo.totalPoolUsd, 0.001), `${soloTotal} vs ${solo.totalPoolUsd}`);

  check("an empty settlement rounds to nothing", roundSettlementToCents(settleMarket([], 1)).length === 0);
}

console.log(failures === 0 ? "\nAll odds checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
