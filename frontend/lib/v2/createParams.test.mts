import { readFileSync } from "node:fs";
import { parseEther } from "viem";
import {
  buildLaunchParams, validateV2Form, msgValueFor, parseWhitelist, parseFirstBuy, taxPercentToBps, effectiveTaxDest,
  previewFirstBuyTokens, isValidTicker, MESSAGES, DEST, isWalletCode, defaultSlippageBps,
  CREATION_FEE, MAX_CREATOR_TAX_BPS, MAX_WHITELIST, MAX_STEALTH_MINUTES, LAUNCH_COOLDOWN_SECONDS,
  type V2FormState, type TokenInfo,
} from "./createParams.js";
import { previewTokensOut } from "../launchConstants.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

type Addr = `0x${string}`;
const ZERO: Addr = "0x0000000000000000000000000000000000000000";
const USDG: Addr = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const A1: Addr = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const A2: Addr = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

const info: TokenInfo = {
  deployer: A1, logo: "ipfs://logo", description: "d",
  socials: { telegram: "", twitter: "", discord: "", website: "", farcaster: "" },
};
const base: V2FormState = {
  name: "Ignition X", symbol: "IGNX", pair: ZERO, pairDecimals: 18,
  baseDest: DEST.Stakers, taxDest: DEST.Stakers, taxBps: 0, stealthMinutes: 0,
  whitelist: "", firstBuy: "", slippageBps: 100, expectedTokensOut: 0n,
};
const ctx = { isTickerTaken: false, cooldownEndsAt: null, now: 1_000_000 };
const form = (patch: Partial<V2FormState>): V2FormState => ({ ...base, ...patch });

// --- The constants are the contract's ----------------------------------------------------------------------------
const src = readFileSync(new URL("../../../v2/contracts/LaunchFactoryV2.sol", import.meta.url), "utf8");
const num = (re: RegExp) => { const m = src.match(re); return m ? m[1].replace(/_/g, "") : undefined; };
check("CREATION_FEE equals the contract's 0.0005 ether", num(/CREATION_FEE\s*=\s*([\d.]+) ether/) === "0.0005" && CREATION_FEE === parseEther("0.0005"));
check("MAX_CREATOR_TAX_BPS equals the contract's", Number(num(/MAX_CREATOR_TAX_BPS\s*=\s*(\d+);/)) === MAX_CREATOR_TAX_BPS);
check("MAX_WHITELIST equals the contract's", Number(num(/MAX_WHITELIST\s*=\s*(\d+);/)) === MAX_WHITELIST);
check("MAX_STEALTH_MINUTES equals the contract's", Number(num(/MAX_STEALTH_MINUTES\s*=\s*(\d+);/)) === MAX_STEALTH_MINUTES);
check("LAUNCH_COOLDOWN equals the contract's one hour", /LAUNCH_COOLDOWN\s*=\s*1 hours;/.test(src) && LAUNCH_COOLDOWN_SECONDS === 3600);
const hookSrc = readFileSync(new URL("../../../v2/contracts/interfaces/IIgnitionXHook.sol", import.meta.url), "utf8");
check("Dest enum order is Stakers, Creator, Burn", /enum Dest\s*\{\s*Stakers,\s*Creator,\s*Burn\s*\}/.test(hookSrc) && DEST.Stakers === 0 && DEST.Creator === 1 && DEST.Burn === 2);

// --- Whitelist ---------------------------------------------------------------------------------------------------
{
  const r = parseWhitelist(`  ${A1.toLowerCase()} , ${A2}\n${A1.toUpperCase().replace("0X", "0x")}\n`);
  check("whitelist is trimmed and split on commas, spaces and new lines", r.addresses.length === 2 && r.invalid.length === 0, JSON.stringify(r));
  check("whitelist deduplicates case-insensitively, keeping the first and checksumming", r.addresses[0] === A1 && r.duplicates.length === 1, JSON.stringify(r));
}
{
  const r = parseWhitelist(`0x1234\nnot-an-address\n${ZERO}\n${A2.slice(0, -1)}`);
  check("whitelist rejects short, non-hex, zero and truncated entries", r.invalid.length === 4 && r.addresses.length === 0, JSON.stringify(r));
  const bad = A2.slice(0, 5) + A2.slice(5, 6).toLowerCase() + (A2[5] === A2[5].toLowerCase() ? A2[5].toUpperCase() : A2[5].toLowerCase()) + A2.slice(7);
  const flipped = parseWhitelist(bad);
  check("whitelist rejects a mixed-case entry with a wrong checksum", flipped.invalid.length === 1, bad);
  check("whitelist accepts an all-lowercase entry (no checksum to check)", parseWhitelist(A2.toLowerCase()).addresses[0] === A2);
}
{
  const ten = Array.from({ length: 10 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`).join("\n");
  const eleven = ten + `\n0x${"b".repeat(40)}`;
  check("ten wallets pass", validateV2Form(form({ whitelist: ten }), ctx).length === 0);
  const errs = validateV2Form(form({ whitelist: eleven }), ctx);
  check("eleven wallets fail with the limit message", errs.includes(MESSAGES.whitelistTooLong), errs.join("|"));
  check("an invalid entry is named in the message", validateV2Form(form({ whitelist: "0xnope" }), ctx).includes(MESSAGES.whitelistInvalid(["0xnope"])));
  check("a repeated entry is reported", validateV2Form(form({ whitelist: `${A1}\n${A1.toLowerCase()}` }), ctx).some((e) => e.startsWith("Listed more than once")));
}

// --- Tax and stealth ---------------------------------------------------------------------------------------------
check("tax 0% to 3% maps to 0 to 300 bps", taxPercentToBps(0) === 0 && taxPercentToBps(3) === 300 && taxPercentToBps(1.5) === 150);
check("tax moves in 10 bps steps (0.1%)", taxPercentToBps(0.1) === 10 && taxPercentToBps(0.14) === 10 && taxPercentToBps(0.16) === 20);
check("tax is clamped to 0-300 bps", taxPercentToBps(9) === 300 && taxPercentToBps(-1) === 0 && taxPercentToBps(Number.NaN) === 0);
check("tax 300 is valid, 310 and 305 are not", validateV2Form(form({ taxBps: 300 }), ctx).length === 0
  && validateV2Form(form({ taxBps: 310 }), ctx).includes(MESSAGES.tax) && validateV2Form(form({ taxBps: 305 }), ctx).includes(MESSAGES.tax)
  && validateV2Form(form({ taxBps: -10 }), ctx).includes(MESSAGES.tax));
check("stealth 0 and 60 are valid", validateV2Form(form({ stealthMinutes: 0 }), ctx).length === 0 && validateV2Form(form({ stealthMinutes: 60 }), ctx).length === 0);
check("stealth 61, -1 and 1.5 are not", [61, -1, 1.5].every((s) => validateV2Form(form({ stealthMinutes: s }), ctx).includes(MESSAGES.stealth)));
check("with no tax the tax destination follows the base destination", effectiveTaxDest(form({ taxBps: 0, baseDest: DEST.Burn, taxDest: DEST.Creator })) === DEST.Burn
  && effectiveTaxDest(form({ taxBps: 50, baseDest: DEST.Burn, taxDest: DEST.Creator })) === DEST.Creator);

// --- Ticker, name, cooldown messages ------------------------------------------------------------------------------
check("ticker rules: 1-12 ASCII letters or digits", isValidTicker("IGNX") && isValidTicker("a1") && !isValidTicker("$IGNX") && !isValidTicker("") && !isValidTicker("ABCDEFGHIJKLM") && !isValidTicker("A B"));
check("invalid ticker message", validateV2Form(form({ symbol: "$IGNX" }), ctx).includes(MESSAGES.ticker));
check("a taken ticker produces the exact message", JSON.stringify(validateV2Form(form({}), { ...ctx, isTickerTaken: true }))
  === JSON.stringify(["That ticker is already taken on Ignition X or on an earlier launch. Choose another."]));
check("an invalid ticker is not also called taken", validateV2Form(form({ symbol: "$" }), { ...ctx, isTickerTaken: true }).length === 1);
check("the cooldown produces the exact message", JSON.stringify(validateV2Form(form({}), { ...ctx, cooldownEndsAt: ctx.now + 125 }))
  === JSON.stringify(["Launch cooldown: you can launch again in 2m 5s."]));
check("an expired cooldown produces nothing", validateV2Form(form({}), { ...ctx, cooldownEndsAt: ctx.now - 1 }).length === 0 && validateV2Form(form({}), { ...ctx, cooldownEndsAt: ctx.now }).length === 0);
check("an empty name is refused", validateV2Form(form({ name: "  " }), ctx).includes(MESSAGES.name));

// --- msg.value -----------------------------------------------------------------------------------------------------
check("native pair: value = 0.0005 ETH + first buy", msgValueFor(form({ pair: ZERO, firstBuy: "0.25" })) === parseEther("0.0005") + parseEther("0.25"));
check("native pair without a first buy: only the fee", msgValueFor(form({ pair: ZERO, firstBuy: "" })) === parseEther("0.0005"));
check("USDG pair: value = 0.0005 ETH, the first buy is paid by approval", msgValueFor(form({ pair: USDG, pairDecimals: 6, firstBuy: "25" })) === parseEther("0.0005"));
check("a live creationFee read overrides the default", msgValueFor(form({ firstBuy: "1" }), 7n) === 7n + parseEther("1"));

// --- First buy parsing ----------------------------------------------------------------------------------------------
check("first buy parses in the pair's decimals", parseFirstBuy("25", 6) === 25_000_000n && parseFirstBuy("0.5", 8) === 50_000_000n && parseFirstBuy("1.000001", 6) === 1_000_001n);
check("first buy rejects too many decimals, junk and negatives", parseFirstBuy("1.0000001", 6) === null && parseFirstBuy("abc", 6) === null && parseFirstBuy("-1", 6) === null && parseFirstBuy(".", 6) === null && parseFirstBuy("1e3", 6) === null);
check("an empty first buy is none", parseFirstBuy("  ", 18) === 0n);
check("a bad first buy is reported", validateV2Form(form({ pair: USDG, pairDecimals: 6, firstBuy: "1.0000001" }), ctx).includes(MESSAGES.firstBuy));
check("slippage outside 0.1%-50% is reported when there is a first buy", validateV2Form(form({ firstBuy: "1", slippageBps: 5 }), ctx).includes(MESSAGES.slippage)
  && validateV2Form(form({ firstBuy: "1", slippageBps: 6000 }), ctx).includes(MESSAGES.slippage)
  && !validateV2Form(form({ firstBuy: "1", slippageBps: 100 }), ctx).includes(MESSAGES.slippage)
  && !validateV2Form(form({ firstBuy: "", slippageBps: 5 }), ctx).includes(MESSAGES.slippage));
check("a first buy past the curve is reported", validateV2Form(form({ firstBuy: "1000" }), { ...ctx, firstBuyExceedsCurve: true }).includes(MESSAGES.exceedsCurve));

// --- buildLaunchParams ----------------------------------------------------------------------------------------------
{
  const expected = 123_456_789_000_000_000_000_000n;
  const p = buildLaunchParams(
    form({ name: "  Ignition X ", symbol: " IGNX ", pair: USDG, pairDecimals: 6, baseDest: DEST.Burn, taxBps: 150, taxDest: DEST.Creator, stealthMinutes: 15,
      whitelist: `${A1}, ${A2.toLowerCase()}`, firstBuy: "25", slippageBps: 250, expectedTokensOut: expected }),
    info,
  );
  check("params carry the form's choices in the factory's field order", JSON.stringify(Object.keys(p)) === JSON.stringify(
    ["name", "symbol", "pair", "baseDest", "creatorTaxBps", "taxDest", "stealthMinutes", "whitelist", "firstBuyAmount", "minTokensOut", "info"]));
  check("name and symbol are trimmed", p.name === "Ignition X" && p.symbol === "IGNX");
  check("pair, destinations, tax and stealth pass through", p.pair === USDG && p.baseDest === 2 && p.creatorTaxBps === 150 && p.taxDest === 1 && p.stealthMinutes === 15);
  check("whitelist is the checksummed, deduplicated list", p.whitelist.length === 2 && p.whitelist[1] === A2);
  check("first buy is in the pair's raw units", p.firstBuyAmount === 25_000_000n);
  check("minTokensOut = preview x (1 - slippage)", p.minTokensOut === (expected * 9750n) / 10000n, String(p.minTokensOut));
  check("info is passed through untouched", p.info === info);
}
{
  const p = buildLaunchParams(form({ firstBuy: "", slippageBps: 100, expectedTokensOut: 5n }), info);
  check("minTokensOut is 0n when there is no first buy (the factory reverts MinOutWithoutFirstBuy otherwise)", p.firstBuyAmount === 0n && p.minTokensOut === 0n);
  check("no whitelist yields an empty array", p.whitelist.length === 0);
  const z = buildLaunchParams(form({ firstBuy: "0", expectedTokensOut: 5n }), info);
  check("a first buy of 0 also gives minTokensOut 0n", z.minTokensOut === 0n);
  const t = buildLaunchParams(form({ taxBps: 0, baseDest: DEST.Burn, taxDest: DEST.Creator }), info);
  check("no tax: the taxDest sent follows the base destination", t.taxDest === DEST.Burn);
}

// --- First-buy preview ---------------------------------------------------------------------------------------------
// The fork rehearsal's launch A bought 0.01 ETH with a 1% creator tax (so a 2% fee) on the ETH range and the
// factory reported what it received in TokenLaunchedV2; the preview must land on it.
{
  const fx = JSON.parse(readFileSync(new URL("../../../indexer/src/v2/fixtures/fork-scenario.json", import.meta.url), "utf8"));
  const log = (fx.logs as { address: string; topics: string[]; data: string }[]).find(
    (l) => l.address.toLowerCase() === fx.contracts.factory.toLowerCase() && l.topics[1] === fx.launches[0].poolId,
  )!;
  const words = log.data.slice(2).match(/.{64}/g)!.map((w) => BigInt("0x" + w));
  const [, taxBps, , , , , , , firstBuy, tokensOut, tickLower, tickUpper] = words;
  const r = previewFirstBuyTokens({ tickLower: Number(tickLower), tickUpper: Number(tickUpper) }, firstBuy, Number(taxBps));
  const rel = Math.abs(Number(r.tokensOut - tokensOut)) / Number(tokensOut);
  check("preview equals the factory's reported first-buy output for the fork's launch A", rel < 1e-9 && r.fillsCurve, `${r.tokensOut} vs ${tokensOut} (rel ${rel})`);
  check("preview fee is 2% of the first buy for a 1% tax", r.fee === firstBuy / 50n);
}
{
  const r = previewFirstBuyTokens({ tickLower: 46000, tickUpper: 206800 }, parseEther("0.099") * 100n / 99n, 0);
  const old = previewTokensOut(0.099, false);
  check("preview agrees with V1's ETH curve helper on the ETH range", Math.abs(Number(r.tokensOut) / 1e18 / old - 1) < 1e-6, `${Number(r.tokensOut) / 1e18} vs ${old}`);
}
{
  check("no first buy previews nothing", previewFirstBuyTokens({ tickLower: 46000, tickUpper: 206800 }, 0n, 0).tokensOut === 0n);
  const huge = previewFirstBuyTokens({ tickLower: 46000, tickUpper: 206800 }, parseEther("1000000"), 0);
  check("a first buy past the far edge is flagged and capped at the whole supply", !huge.fillsCurve && huge.tokensOut > 0n && huge.tokensOut <= 10n ** 27n);
  const small = previewFirstBuyTokens({ tickLower: 46000, tickUpper: 206800 }, parseEther("1"), 0);
  const big = previewFirstBuyTokens({ tickLower: 46000, tickUpper: 206800 }, parseEther("2"), 0);
  check("more in gives more out, with a rising price", big.tokensOut > small.tokensOut && big.tokensOut < small.tokensOut * 2n);
  // A 6-decimals pair worth 1 ETH per whole token: one raw unit is worth 1e12 wei, so its range's ticks shift up
  // by ln(1e12)/ln(1.0001) = 276,324 and 1 whole token (1e6 raw) must buy what 1 ETH buys on the ETH range.
  const shift = 276_324;
  const eth = previewFirstBuyTokens({ tickLower: 46000, tickUpper: 206800 }, parseEther("1"), 0);
  const six = previewFirstBuyTokens({ tickLower: 46000 + shift, tickUpper: 206800 + shift }, 1_000_000n, 0);
  check("a 6-decimals pair on a shifted range prices the same as ETH", Math.abs(Number(six.tokensOut) / Number(eth.tokensOut) - 1) < 1e-3, `${six.tokensOut} vs ${eth.tokensOut}`);
}

// --- A first buy is never sent without a minimum ---------------------------------------------------------------------
{
  const fb = { firstBuy: "1", slippageBps: 100 };
  check("a first buy with no estimate is blocked", validateV2Form(form({ ...fb, expectedTokensOut: 0n }), ctx).includes(MESSAGES.noPreview));
  check("a first buy with an estimate is not blocked for it", !validateV2Form(form({ ...fb, expectedTokensOut: 10n ** 24n }), ctx).includes(MESSAGES.noPreview));
  check("a first buy whose minimum rounds to 0 is blocked", validateV2Form(form({ ...fb, expectedTokensOut: 1n, slippageBps: 5000 }), ctx).includes(MESSAGES.noPreview));
  check("no first buy needs no estimate", !validateV2Form(form({ firstBuy: "", expectedTokensOut: 0n }), ctx).includes(MESSAGES.noPreview));
  let threw = "";
  try { buildLaunchParams(form({ ...fb, expectedTokensOut: 0n }), info); } catch (e: any) { threw = e.message; }
  check("buildLaunchParams refuses a first buy with minTokensOut 0", threw === MESSAGES.noPreview, threw);
  threw = "";
  try { buildLaunchParams(form({ ...fb, expectedTokensOut: 1n, slippageBps: 5000 }), info); } catch (e: any) { threw = e.message; }
  check("buildLaunchParams refuses a minimum that rounds to 0", threw === MESSAGES.noPreview, threw);
  check("buildLaunchParams still builds with no first buy", buildLaunchParams(form({ firstBuy: "", expectedTokensOut: 0n }), info).minTokensOut === 0n);
}

// --- Default slippage ------------------------------------------------------------------------------------------------------
check("default slippage is 1% for ETH and 3% for an ERC-20 pair", defaultSlippageBps(true) === 100 && defaultSlippageBps(false) === 300);

// --- Whitelist entries that cannot be wallets -----------------------------------------------------------------------------
{
  const factory = "0xd3D4ba9673Dea4c871361a305455EE128486Da7e";
  const reserved = [factory.toLowerCase(), "0x2201b9402093d631A4bD5178204571616b0DaACC"];
  const errs = validateV2Form(form({ whitelist: A1 + "\n" + factory }), { ...ctx, protocolAddresses: reserved });
  check("a protocol contract in the whitelist is reported by address", errs.includes(MESSAGES.whitelistProtocol([factory])), errs.join("|"));
  check("a protocol contract is matched case-insensitively", validateV2Form(form({ whitelist: factory.toLowerCase() }), { ...ctx, protocolAddresses: reserved }).length === 1);
  const withCode = validateV2Form(form({ whitelist: A1 + ", " + A2 }), { ...ctx, contractWhitelistEntries: [A2.toLowerCase()] });
  check("an entry with contract code is reported as not a wallet", withCode.length === 1 && withCode[0] === MESSAGES.whitelistContract([A2]), withCode.join("|"));
  check("no contract entries and no protocol addresses add nothing", validateV2Form(form({ whitelist: A1 + ", " + A2 }), ctx).length === 0);
  const del = "0xef0100" + "ab".repeat(20);
  check("isWalletCode: no code is a wallet", isWalletCode("0x") && isWalletCode(undefined) && isWalletCode(null));
  check("isWalletCode: an EIP-7702 delegation (0xef0100 + 20 bytes, 23 bytes in all) is a wallet", isWalletCode(del) && isWalletCode("0xef0100" + "AB".repeat(20)));
  check("isWalletCode: an upper-case prefix is normalised", isWalletCode("0XEF0100" + "ab".repeat(20)) && isWalletCode("0xEF0100" + "ab".repeat(20)));
  check("isWalletCode: any other code is a contract", !isWalletCode("0x6080604052") && !isWalletCode(del + "00") && !isWalletCode("0xef0100" + "ab".repeat(19)) && !isWalletCode("0xef0101" + "ab".repeat(20)));
}

console.log(failures === 0 ? "\nAll create-form checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
