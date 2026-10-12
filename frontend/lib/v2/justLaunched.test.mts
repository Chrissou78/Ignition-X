// Run: npx tsx lib/v2/justLaunched.test.mts
// The launch row rebuilt from a createToken receipt must be the row the indexer writes. Launch A of the preview
// fixture IS the indexer's launchRow output for a real fork launch, so its TokenLaunchedV2 event is re-encoded
// here and the rebuilt row compared with it field by field.
import { encodeAbiParameters, encodeEventTopics, getAddress, type Abi, type Log } from "viem";
import { v2Abis } from "../../config/v2.generated.js";
import { PREVIEW_LAUNCH_A, PREVIEW_WHITELIST_A } from "./previewFixture.js";
import { findLaunchedEvent, launchRowFromEvent, launchedTxFromSearch, pairInfo, withLaunchedTx } from "./justLaunched.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const A = PREVIEW_LAUNCH_A;
const FACTORY = getAddress("0x00000000000000000000000000000000000fac70");
const factoryAbi = v2Abis.factory as unknown as Abi;
const TX = A.tx_hash as `0x${string}`;

function launchedLog(address: string, token: string, logIndex: number): Log {
  const ev = (factoryAbi as any[]).find((x) => x.type === "event" && x.name === "TokenLaunchedV2");
  const args: Record<string, unknown> = {
    id: A.pool_id, token, creator: A.creator, pair: A.pair_currency, creatorTaxBps: A.creator_tax_bps, baseDest: A.base_dest,
    taxDest: A.tax_dest, stealthMinutes: 10, stakingPool: A.staking_pool_address, creatorVault: A.creator_vault_address,
    whitelist: PREVIEW_WHITELIST_A, firstBuyAmount: BigInt(A.first_buy_amount!), firstBuyTokensOut: BigInt(A.first_buy_tokens_out!),
    tickLower: A.range_tick_lower, tickUpper: A.range_tick_upper, meanTick: A.oracle_mean_tick,
  };
  const topics = encodeEventTopics({ abi: [ev], eventName: "TokenLaunchedV2", args } as any);
  const nonIndexed = ev.inputs.filter((i: any) => !i.indexed);
  const data = encodeAbiParameters(nonIndexed, nonIndexed.map((i: any) => args[i.name]));
  return { address, topics, data, logIndex, blockNumber: BigInt(A.block_number), transactionHash: TX, transactionIndex: 0, blockHash: "0x" + "00".repeat(32), removed: false } as unknown as Log;
}

console.log("\n?launched= link");
{
  check("read from the search string", launchedTxFromSearch(`?launched=${TX}`) === TX);
  check("anything that is not a tx hash is ignored", launchedTxFromSearch("?launched=0x1234") === null && launchedTxFromSearch("?x=1") === null);
  check("added to a path", withLaunchedTx("/4663/token/0xabc", TX) === `/4663/token/0xabc?launched=${TX}`);
  check("added to a URL that already has a query", withLaunchedTx("https://ignition-x.com/t?a=1", TX) === `https://ignition-x.com/t?a=1&launched=${TX}`);
  check("no hash: unchanged", withLaunchedTx("/t", undefined) === "/t");
}

console.log("\nrow rebuilt from the receipt = the indexer's launchRow");
{
  const logs = [launchedLog(getAddress("0x0000000000000000000000000000000000000bad"), A.token_address, 1), launchedLog(FACTORY, A.token_address, 4)];
  const e = findLaunchedEvent(logs, { factory: FACTORY, factoryAbi, token: A.token_address });
  check("found, from the factory only", e !== null && e.logIndex === 4);
  check("not for another token", findLaunchedEvent(logs, { factory: FACTORY, factoryAbi, token: "0x0000000000000000000000000000000000000001" }) === null);
  const row = launchRowFromEvent(e!, {
    txHash: TX, blockNumber: BigInt(A.block_number), blockTime: new Date(A.timestamp), name: A.name, symbol: A.symbol,
    pair: pairInfo([], A.pair_currency!)!, tickSpacing: A.tick_spacing!,
  });
  const skip = new Set(["id", "eth_collected_running"]);
  const diffs = Object.keys(A).filter((k) => !skip.has(k) && JSON.stringify((A as any)[k]) !== JSON.stringify((row as any)[k]));
  check("every column matches", diffs.length === 0, diffs.map((k) => `${k}: ${JSON.stringify((A as any)[k])} vs ${JSON.stringify((row as any)[k])}`).join("; "));
  check("id 0: no database read keys off it", row.id === 0);
  check("not graduated, no pool value yet", row.graduated === false && row.eth_collected_running === null);
}

console.log("\npairInfo");
{
  const pairs = [{ symbol: "USDG", address: "0x00000000000000000000000000000000000000Ee", decimals: 6 }];
  check("a listed pair", JSON.stringify(pairInfo(pairs, "0x00000000000000000000000000000000000000ee")) === JSON.stringify({ symbol: "USDG", decimals: 6 }));
  check("native ETH", pairInfo(pairs, "0x0000000000000000000000000000000000000000")?.decimals === 18);
  check("unknown pair: null (its decimals are read, never guessed)", pairInfo(pairs, "0x0000000000000000000000000000000000000001") === null);
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
