import assert from "node:assert/strict";
import { chainConstants } from "./chainConstants.js";
import { chains } from "./chains.js";
import { REGISTRY } from "./chains.generated.js";
import { GRADUATION_ETH_THRESHOLD, graduationThreshold } from "../lib/launchConstants.js";
import { V2_GRADUATION_ETH, v2GraduationProgress, v2ListBonding } from "../lib/v2/tokenPage.js";
import { getGeckoTerminalOhlcv } from "../lib/geckoterminal.js";

// --- Robinhood: every value is what the app hard-coded before the constants existed. -------------------------------
// The expected values below are written out literally (not read back from the module) so a changed constant fails here.
const rh = chainConstants("robinhood");
assert.deepEqual(rh.hubTokens, ["0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"], "swap hub = USDG (was HUB_TOKENS.robinhood)");
assert.equal(rh.geckoterminalNetwork, "robinhood", "gecko network (was GECKOTERMINAL_NETWORK_SLUGS.robinhood)");
assert.equal(rh.dexscreenerSlug, "robinhood", "dexscreener id (was chains.ts dexscreenerSlug)");
assert.equal(rh.feeSafe, "0x72388d2b7ABaC743107a3251C6652B9d49C215C4", "fee Safe (was ROBINHOOD_MULTISIG)");
assert.equal(rh.keeper, "0x3E34377f0e54E10814Dd84c05D545F8a5C976049", "keeper wallet that pays the fee-sweep gas");
assert.deepEqual(rh.explorerApi, { kind: "blockscout", base: "https://robinhoodchain.blockscout.com" }, "explorer API");
assert.equal(rh.graduationNative, 4.2, "graduation (was GRADUATION_ETH_THRESHOLD)");
assert.deepEqual(rh.obsoleteTokens, ["0xcddb2d9838b7edab2f04af4943a6efe42c2f9f49"], "obsolete tokens (was OBSOLETE_TOKEN_ADDRESSES)");

// The explorer base is the registry's explorer URL, so the token list reads the same host it always did.
assert.equal(rh.explorerApi?.base, REGISTRY.find((c) => c.slug === "robinhood")?.explorerUrl);

// Testnet: what it had before (a Blockscout explorer, the shared 4.2 graduation), and nothing else.
const tn = chainConstants("robinhood-testnet");
assert.deepEqual(tn.hubTokens, []);
assert.equal(tn.geckoterminalNetwork, null, "testnet was not in the gecko map");
assert.equal(tn.dexscreenerSlug, null, "testnet had no dexscreenerSlug");
assert.equal(tn.feeSafe, null, "the fee-wallets view only ever read Robinhood's Safe");
assert.equal(tn.keeper, null, "no keeper on the testnet");
assert.deepEqual(tn.explorerApi, { kind: "blockscout", base: "https://explorer.testnet.chain.robinhood.com" });
assert.equal(tn.explorerApi?.base, REGISTRY.find((c) => c.slug === "robinhood-testnet")?.explorerUrl);
assert.equal(tn.graduationNative, 4.2);
assert.deepEqual(tn.obsoleteTokens, []);

// --- Defaults. ------------------------------------------------------------------------------------------------------
const empty = { hubTokens: [], geckoterminalNetwork: null, dexscreenerSlug: null, feeSafe: null, keeper: null, explorerApi: null, graduationNative: null, obsoleteTokens: [] };
assert.deepEqual(chainConstants("no-such-chain"), empty);
assert.deepEqual(chainConstants("__proto__"), empty, "a prototype key is not a chain");
assert.deepEqual(chainConstants("toString"), empty);
assert.equal(chainConstants("base").graduationNative, null);

// --- Coming-soon chains: third-party ids only, each one confirmed against the service (see chainConstants.ts). -------
const ids: Record<string, [string, string]> = {
  base: ["base", "base"], arbitrum: ["arbitrum", "arbitrum"], optimism: ["optimism", "optimism"], unichain: ["unichain", "unichain"],
  ethereum: ["eth", "ethereum"], bsc: ["bsc", "bsc"], avalanche: ["avax", "avalanche"], polygon: ["polygon_pos", "polygon"],
  elysium: ["elysium", "elysium"],
};
const comingSoon = REGISTRY.filter((c) => c.status === "coming-soon").map((c) => c.slug).sort();
assert.deepEqual(comingSoon, Object.keys(ids).sort(), "every coming-soon chain has an entry here");
for (const [slug, [gecko, dex]] of Object.entries(ids)) {
  const c = chainConstants(slug);
  assert.equal(c.geckoterminalNetwork, gecko, `${slug} gecko`);
  assert.equal(c.dexscreenerSlug, dex, `${slug} dexscreener`);
  assert.deepEqual([c.hubTokens, c.feeSafe, c.keeper, c.explorerApi, c.graduationNative, c.obsoleteTokens], [[], null, null, null, null, []], `${slug} has nothing else yet`);
}

// --- Every consumer resolves to the pre-change value on Robinhood. --------------------------------------------------
// config/chains.ts (feeds useDexPaid, /api/dex-paid and PROBETS pricing through chain.dexscreenerSlug).
assert.equal(chains.find((c) => c.slug === "robinhood")?.dexscreenerSlug, "robinhood");
assert.equal(chains.find((c) => c.slug === "robinhood-testnet")?.dexscreenerSlug, undefined);
// The fee Safe is still the chain's configured platform fee recipient.
assert.equal(chains.find((c) => c.slug === "robinhood")?.platformFeeRecipient, rh.feeSafe);
// lib/launchConstants.ts: V1 maths, the calculator, V2 and the token page.
assert.equal(GRADUATION_ETH_THRESHOLD, 4.2);
assert.equal(graduationThreshold("robinhood"), 4.2);
assert.equal(graduationThreshold("robinhood-testnet"), 4.2);
assert.equal(graduationThreshold("base"), 4.2, "a chain with no value of its own falls back to the default");
assert.equal(V2_GRADUATION_ETH, 4.2);
const row = { graduated: false, eth_collected_running: "2.1" };
assert.equal(v2GraduationProgress(row).thresholdEth, 4.2);
assert.equal(v2GraduationProgress(row, graduationThreshold("robinhood")).percent, 50);
assert.deepEqual(v2ListBonding(row, 2), v2ListBonding(row, 2, graduationThreshold("robinhood")));

// lib/geckoterminal.ts: the URL the price chart's fallback requests.
const requested: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => { requested.push(String(url)); return { ok: false } as Response; }) as typeof fetch;
try {
  await getGeckoTerminalOhlcv("robinhood", "0xpool", "0xtoken", "hour", 4, 42);
  await getGeckoTerminalOhlcv("robinhood-testnet", "0xpool", "0xtoken");
  await getGeckoTerminalOhlcv("unknown", "0xpool", "0xtoken");
  await getGeckoTerminalOhlcv("polygon", "0xpool", "0xtoken", "day", 1, 30);
} finally {
  globalThis.fetch = realFetch;
}
assert.deepEqual(requested, [
  "https://api.geckoterminal.com/api/v2/networks/robinhood/pools/0xpool/ohlcv/hour?aggregate=4&limit=42",
  "https://api.geckoterminal.com/api/v2/networks/polygon_pos/pools/0xpool/ohlcv/day?aggregate=1&limit=30",
], "robinhood is requested exactly as before; a chain GeckoTerminal has no id for makes no request");

console.log("chainConstants: all checks passed");
