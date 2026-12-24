// Run: cd frontend && npx tsx lib/v2/swapErrors.test.mts
import { existsSync, readFileSync } from "node:fs";
import {
  BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, UserRejectedRequestError,
  encodeErrorResult, toFunctionSelector, type Abi, type AbiError,
} from "viem";
import { v2Abis } from "../../config/v2.js";
import { describeSwapError, swapErrorAbi, swapErrorMessage, v2QuoterAbi, v2SwapRouterAbi, type SwapErrorContext } from "./swapErrors.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const HOOK = "0x2201b9402093d631A4bD5178204571616b0DaACC";
const buyEth: SwapErrorContext = { side: "buy", tokenSymbol: "FXA", pairSymbol: "ETH", pairDecimals: 18 };
const sellUsdg: SwapErrorContext = { side: "sell", tokenSymbol: "FXB", pairSymbol: "USDG", pairDecimals: 6 };

const enc = (errorName: string, args: unknown[] = []) => encodeErrorResult({ abi: swapErrorAbi, errorName, args } as never);
// A real viem failure as simulateContract on the router raises it: the revert data decoded against the ABI the
// call was made with (v2SwapRouterAbi), wrapped in ContractFunctionExecutionError.
function routerRevert(data: `0x${string}`) {
  const abi = v2SwapRouterAbi as unknown as Abi;
  const cause = new ContractFunctionRevertedError({ abi, data, functionName: "execute" });
  return new ContractFunctionExecutionError(cause, { abi, functionName: "execute", args: [] });
}
function quoterRevert(data: `0x${string}`) {
  const abi = v2QuoterAbi as unknown as Abi;
  const cause = new ContractFunctionRevertedError({ abi, data, functionName: "quoteExactInputSingle" });
  return new ContractFunctionExecutionError(cause, { abi, functionName: "quoteExactInputSingle", args: [] });
}
// A hook error as the PoolManager bubbles it: WrappedError(hook, the callback's selector, reason, HookCallFailed).
const wrapped = (hookError: string, callback = "beforeSwap(address,(address,address,uint24,int24,address),(bool,int256,uint160),bytes)") =>
  enc("WrappedError", [HOOK, toFunctionSelector(callback), enc(hookError), enc("HookCallFailed")]);

// --- The hook's errors are all in the generated ABI and in the decoding ABI ------------------------------------------
{
  const src = readFileSync(new URL("../../../v2/contracts/interfaces/IIgnitionXHook.sol", import.meta.url), "utf8");
  const declared = [...src.matchAll(/^\s*error (\w+)\(/gm)].map((m) => m[1]);
  const inAbi = new Set((swapErrorAbi as readonly { type: string; name?: string }[]).filter((x) => x.type === "error").map((x) => x.name));
  check("every IIgnitionXHook error is in the decoding ABI", declared.length >= 20 && declared.every((n) => inAbi.has(n)), declared.filter((n) => !inAbi.has(n)).join(","));
  const hookAbi = new Set((v2Abis.hook as readonly { type: string; name?: string }[]).filter((x) => x.type === "error").map((x) => x.name));
  check("PartialFillUnsupported and ExactOutputDisabledDuringSnipe are hook errors", hookAbi.has("PartialFillUnsupported") && hookAbi.has("ExactOutputDisabledDuringSnipe"));
}

// --- The hand-written fragments match the vendored Uniswap sources ---------------------------------------------------
{
  const base = new URL("../../../v2/node_modules/@uniswap/", import.meta.url);
  const sources: [string, string][] = [
    ["WrappedError", "v4-core/src/libraries/CustomRevert.sol"],
    ["HookCallFailed", "v4-core/src/libraries/Hooks.sol"],
    ["CurrencyNotSettled", "v4-core/src/interfaces/IPoolManager.sol"],
    ["PoolNotInitialized", "v4-core/src/interfaces/IPoolManager.sol"],
    ["SwapAmountCannotBeZero", "v4-core/src/interfaces/IPoolManager.sol"],
    ["V4TooLittleReceived", "v4-periphery/src/interfaces/IV4Router.sol"],
    ["V4TooMuchRequested", "v4-periphery/src/interfaces/IV4Router.sol"],
    ["UnexpectedRevertBytes", "v4-periphery/src/libraries/QuoterRevert.sol"],
    ["NotEnoughLiquidity", "v4-periphery/src/base/BaseV4Quoter.sol"],
    ["AllowanceExpired", "v4-periphery/lib/permit2/src/interfaces/IAllowanceTransfer.sol"],
    ["InsufficientAllowance", "v4-periphery/lib/permit2/src/interfaces/IAllowanceTransfer.sol"],
  ];
  const typesOf = (decl: string) =>
    decl.split(",").map((p) => p.trim().split(/\s+/)[0]).filter(Boolean)
      .map((t) => (t === "PoolId" ? "bytes32" : t));
  const errors = (swapErrorAbi as readonly AbiError[]).filter((x) => x.type === "error");
  for (const [name, file] of sources) {
    const url = new URL(file, base);
    if (!existsSync(url)) { check(`${name}: source present`, false, file); continue; }
    const m = readFileSync(url, "utf8").match(new RegExp(`error ${name}\\(([^)]*)\\)`));
    const ours = errors.find((e) => e.name === name);
    const want = m ? `${name}(${typesOf(m[1]).join(",")})` : "missing";
    const got = ours ? `${ours.name}(${ours.inputs.map((i) => i.type).join(",")})` : "missing";
    check(`${name} matches ${file}`, want === got, `${got} vs ${want}`);
  }
}

// --- The errors the brief names, decoded from real viem errors -------------------------------------------------------
{
  const partial = swapErrorMessage(routerRevert(wrapped("PartialFillUnsupported")), buyEth) ?? "";
  check("PartialFillUnsupported (wrapped by the PoolManager) is unwrapped and explained", /only partly fill/.test(partial) && /smaller amount/.test(partial), partial);

  const exactOut = swapErrorMessage(routerRevert(wrapped("ExactOutputDisabledDuringSnipe")), buyEth) ?? "";
  check("ExactOutputDisabledDuringSnipe names the three seconds and the pair", /three seconds/.test(exactOut) && /exact amount of ETH/.test(exactOut), exactOut);

  const slip = swapErrorMessage(routerRevert(enc("V4TooLittleReceived", [5_000_000n * 10n ** 18n, 4_900_000n * 10n ** 18n])), buyEth) ?? "";
  check("V4TooLittleReceived on a buy gives both amounts in the token", /4,900,000 FXA, below your minimum of 5,000,000 FXA/.test(slip) && /slippage/.test(slip), slip);

  const slipSell = swapErrorMessage(routerRevert(enc("V4TooLittleReceived", [25_000_000n, 24_500_000n])), sellUsdg) ?? "";
  check("V4TooLittleReceived on a USDG sell uses USDG and its 6 decimals", /24\.5 USDG, below your minimum of 25 USDG/.test(slipSell), slipSell);

  const expired = swapErrorMessage(routerRevert(enc("AllowanceExpired", [1_800_000_000n])), sellUsdg) ?? "";
  check("Permit2 AllowanceExpired", /approval of the router has expired/.test(expired), expired);
  const short = swapErrorMessage(routerRevert(enc("InsufficientAllowance", [1n])), sellUsdg) ?? "";
  check("Permit2 InsufficientAllowance", /not approved the router/.test(short), short);
  const deadline = swapErrorMessage(routerRevert(enc("TransactionDeadlinePassed")), buyEth) ?? "";
  check("Universal Router deadline", /deadline passed/.test(deadline), deadline);
}

// --- Wrappers: router command failure, quoter revert bytes, unknown inner errors --------------------------------------
{
  const viaCommand = swapErrorMessage(routerRevert(enc("ExecutionFailed", [0n, wrapped("PartialFillUnsupported")])), buyEth) ?? "";
  check("ExecutionFailed -> WrappedError -> hook error is unwrapped twice", /only partly fill/.test(viaCommand), viaCommand);

  const quote = swapErrorMessage(quoterRevert(enc("UnexpectedRevertBytes", [wrapped("PartialFillUnsupported")])), buyEth) ?? "";
  check("a quote reverting with the hook's error inside UnexpectedRevertBytes is explained", /only partly fill/.test(quote), quote);

  const notEnough = swapErrorMessage(quoterRevert(enc("NotEnoughLiquidity", ["0x" + "ab".repeat(32)])), sellUsdg) ?? "";
  check("the quoter's NotEnoughLiquidity", /cannot fill this whole amount/.test(notEnough), notEnough);

  const unknownInner = swapErrorMessage(routerRevert(enc("WrappedError", [HOOK, "0x12345678", "0xdeadbeef", "0x"])), buyEth) ?? "";
  check("a wrapped error the ABI does not know is shown by selector", /hook refused this trade \(unknown error 0xdeadbeef\)/.test(unknownInner), unknownInner);

  const emptyInner = swapErrorMessage(routerRevert(enc("WrappedError", [HOOK, "0x12345678", "0x", "0x"])), buyEth) ?? "";
  check("a wrapped error with empty reason still reads as the hook's refusal", emptyInner === "The Ignition X hook refused this trade", emptyInner);

  // Nesting deeper than the cap stops instead of recursing for ever.
  let deep = wrapped("PartialFillUnsupported");
  for (let i = 0; i < 8; i++) deep = enc("ExecutionFailed", [0n, deep]);
  const capped = swapErrorMessage(routerRevert(deep), buyEth) ?? "";
  check("deep nesting is capped", /router could not complete/.test(capped), capped);
}

// --- Fallbacks ---------------------------------------------------------------------------------------------------------
check("an unmapped error is shown by name", describeSwapError("SomethingNew", [], buyEth) === "The trade was refused by the contract (SomethingNew).");
check("a user rejection in the wallet", swapErrorMessage(new BaseError("denied", { cause: new UserRejectedRequestError(new Error("no")) }), buyEth) === "You declined the request in your wallet.");
check("a network error is not a decodable revert", swapErrorMessage(new Error("fetch failed"), buyEth) === undefined && swapErrorMessage(undefined, buyEth) === undefined);
{
  const plain = encodeErrorResult({ abi: [{ type: "error", name: "Error", inputs: [{ type: "string" }] }], errorName: "Error", args: ["TRANSFER_FROM_FAILED"] });
  const m = swapErrorMessage(routerRevert(plain), sellUsdg) ?? "";
  check("Permit2's TRANSFER_FROM_FAILED names the input token", /FXB transfer failed/.test(m), m);
  const other = encodeErrorResult({ abi: [{ type: "error", name: "Error", inputs: [{ type: "string" }] }], errorName: "Error", args: ["nope"] });
  check("another revert string is passed on", swapErrorMessage(routerRevert(other), buyEth) === "The trade was refused: nope.");
  const unknownTop = swapErrorMessage(routerRevert("0xdeadbeef"), buyEth) ?? "";
  check("an unknown top-level selector is named", /unknown error 0xdeadbeef/.test(unknownTop), unknownTop);
}
check("balance errors name the input token", /USDG balance is too low/.test(describeSwapError("ERC20InsufficientBalance", [HOOK, 1n, 2n], { ...sellUsdg, side: "buy" })));

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll swap error checks passed.");
