import { decodeErrorResult, formatUnits, type Abi, type Hex } from "viem";
import { v2Abis } from "../../config/v2.generated";
import { universalRouterAbi, v4QuoterAbi } from "./encode";
import { decodeRevert } from "./factoryErrors";

// Reads a failed V2 trade (a quote, a simulation before the wallet prompt, or a replay of a mined revert) as a
// sentence a trader can act on. A swap runs through three layers of other people's contracts (the Universal
// Router, the V4 PoolManager and Permit2) before it reaches the Ignition X hook, and each has its own errors, so
// they are all declared here and decoded together. Pure, so it can be tested without a chain.

// The errors of the contracts a swap passes through, as ABI fragments (the generated ABI only covers the V2
// protocol's own contracts). Signatures are copied from v4-core, v4-periphery, permit2, the Universal Router
// and OpenZeppelin's ERC20 (the launch token), and swapErrors.test.mts checks the ones vendored in
// v2/node_modules against their source.
const PERIPHERY_ERRORS = [
  // v4-core CustomRevert: a hook's revert reaches the caller wrapped, with the hook's own error in `reason`.
  { type: "error", name: "WrappedError", inputs: [{ name: "target", type: "address" }, { name: "selector", type: "bytes4" }, { name: "reason", type: "bytes" }, { name: "details", type: "bytes" }] },
  { type: "error", name: "HookCallFailed", inputs: [] },
  { type: "error", name: "CurrencyNotSettled", inputs: [] },
  { type: "error", name: "PoolNotInitialized", inputs: [] },
  { type: "error", name: "SwapAmountCannotBeZero", inputs: [] },
  // v4-periphery V4Router: the slippage floors.
  { type: "error", name: "V4TooLittleReceived", inputs: [{ name: "minAmountOutReceived", type: "uint256" }, { name: "amountReceived", type: "uint256" }] },
  { type: "error", name: "V4TooMuchRequested", inputs: [{ name: "maxAmountInRequested", type: "uint256" }, { name: "amountRequested", type: "uint256" }] },
  // v4-periphery V4Quoter: a failed simulation comes back wrapped, and a quote that cannot be filled in full is refused.
  { type: "error", name: "UnexpectedRevertBytes", inputs: [{ name: "revertData", type: "bytes" }] },
  { type: "error", name: "NotEnoughLiquidity", inputs: [{ name: "poolId", type: "bytes32" }] },
  // Permit2 AllowanceTransfer: the router's allowance for an ERC-20 input.
  { type: "error", name: "AllowanceExpired", inputs: [{ name: "deadline", type: "uint256" }] },
  { type: "error", name: "InsufficientAllowance", inputs: [{ name: "amount", type: "uint256" }] },
  // Universal Router.
  { type: "error", name: "TransactionDeadlinePassed", inputs: [] },
  { type: "error", name: "ExecutionFailed", inputs: [{ name: "commandIndex", type: "uint256" }, { name: "message", type: "bytes" }] },
  // OpenZeppelin ERC20 (the launch token, and the shape most pair tokens use).
  { type: "error", name: "ERC20InsufficientBalance", inputs: [{ name: "sender", type: "address" }, { name: "balance", type: "uint256" }, { name: "needed", type: "uint256" }] },
  { type: "error", name: "ERC20InsufficientAllowance", inputs: [{ name: "spender", type: "address" }, { name: "allowance", type: "uint256" }, { name: "needed", type: "uint256" }] },
] as const;

const hookErrors = (v2Abis.hook as readonly { type: string }[]).filter((x) => x.type === "error");

/** Every error a V2 swap can come back with, for decoding. */
export const swapErrorAbi = [...hookErrors, ...PERIPHERY_ERRORS] as unknown as Abi;

/** The router's `execute` with every error a swap can raise, so viem decodes them in a simulation or a send. */
export const v2SwapRouterAbi = [...universalRouterAbi, ...PERIPHERY_ERRORS, ...hookErrors] as unknown as typeof universalRouterAbi;

/** The V4 Quoter with the same errors, so a failed quote names its reason. */
export const v2QuoterAbi = [...v4QuoterAbi, ...PERIPHERY_ERRORS, ...hookErrors] as unknown as typeof v4QuoterAbi;

/** What the messages need to name amounts: which way the trade goes and both tokens' symbols and decimals. */
export interface SwapErrorContext {
  side: "buy" | "sell";
  tokenSymbol: string;
  pairSymbol: string;
  pairDecimals: number;
}

const amount = (raw: unknown, decimals: number) => {
  try {
    return Number(formatUnits(raw as bigint, decimals)).toLocaleString("en-US", { maximumFractionDigits: decimals <= 8 ? decimals : 6 });
  } catch {
    return String(raw);
  }
};

/** The output side of the trade: what V4TooLittleReceived is counting. */
const outSide = (ctx: SwapErrorContext) =>
  ctx.side === "buy" ? { symbol: ctx.tokenSymbol, decimals: 18 } : { symbol: ctx.pairSymbol, decimals: ctx.pairDecimals };
const inSide = (ctx: SwapErrorContext) =>
  ctx.side === "buy" ? { symbol: ctx.pairSymbol, decimals: ctx.pairDecimals } : { symbol: ctx.tokenSymbol, decimals: 18 };

/// The error inside a `bytes` argument (a wrapped hook error, a quoter's revert data, a router command's
/// message), or undefined when it is empty or not one this module knows.
function decodeInner(data: unknown): { errorName: string; args: readonly unknown[] } | { selector: string } | undefined {
  if (typeof data !== "string" || data.length < 10) return undefined;
  try {
    const d = decodeErrorResult({ abi: swapErrorAbi, data: data as Hex });
    return { errorName: d.errorName, args: (d.args ?? []) as readonly unknown[] };
  } catch {
    return { selector: data.slice(0, 10) };
  }
}

/// The sentence for one decoded error. `depth` stops a pathological nesting of wrappers.
export function describeSwapError(errorName: string, args: readonly unknown[], ctx: SwapErrorContext, depth = 0): string {
  const unwrap = (bytes: unknown, fallback: string) => {
    if (depth > 4) return fallback;
    const inner = decodeInner(bytes);
    if (!inner) return fallback;
    if ("selector" in inner) return `${fallback} (unknown error ${inner.selector})`;
    return describeSwapError(inner.errorName, inner.args, ctx, depth + 1);
  };
  switch (errorName) {
    // The hook's own rules.
    case "PartialFillUnsupported":
      return "This trade would only partly fill: it runs past the end of the launch range. Ignition X refuses partial fills so you never pay a fee on volume that did not trade. Try a smaller amount.";
    case "ExactOutputDisabledDuringSnipe":
      return `Exact-output buys are refused for the first three seconds after launch. Buy with an exact amount of ${ctx.pairSymbol} instead, or wait a few seconds.`;
    case "NotRegistered":
    case "BadPoolKey":
      return "This pool is not an Ignition X launch pool, so the trade was refused.";
    case "LiquidityLocked":
      return "Liquidity in Ignition X pools is locked for good and cannot be removed.";
    // The pool and the router.
    case "WrappedError":
      return unwrap(args[2], "The Ignition X hook refused this trade");
    case "HookCallFailed":
      return "The Ignition X hook refused this trade.";
    case "PoolNotInitialized":
      return "This token's pool does not exist on this chain.";
    case "CurrencyNotSettled":
      return `The trade did not pay in the full amount of ${inSide(ctx).symbol}. Check your balance and try again.`;
    case "SwapAmountCannotBeZero":
      return "Enter an amount first.";
    case "V4TooLittleReceived": {
      const out = outSide(ctx);
      return `The price moved: this trade would now return ${amount(args[1], out.decimals)} ${out.symbol}, below your minimum of ${amount(args[0], out.decimals)} ${out.symbol}. Raise the slippage or try again.`;
    }
    case "V4TooMuchRequested": {
      const inn = inSide(ctx);
      return `The price moved: this trade would now cost ${amount(args[1], inn.decimals)} ${inn.symbol}, above your maximum of ${amount(args[0], inn.decimals)} ${inn.symbol}. Raise the slippage or try again.`;
    }
    case "TransactionDeadlinePassed":
      return "The trade's deadline passed before it was mined. Try again.";
    case "ExecutionFailed":
      return unwrap(args[1], "The router could not complete the trade");
    // The quoter.
    case "UnexpectedRevertBytes":
      return unwrap(args[0], "No quote for this amount");
    case "NotEnoughLiquidity":
      return "The pool cannot fill this whole amount: it runs past the end of the launch range. Try a smaller amount.";
    // Permit2 and the tokens.
    case "AllowanceExpired":
      return "Your Permit2 approval of the router has expired. Trade again to renew it.";
    case "InsufficientAllowance":
      return "Permit2 has not approved the router for this amount. Trade again to approve it.";
    case "ERC20InsufficientBalance":
      return `Your ${inSide(ctx).symbol} balance is too low for this trade.`;
    case "ERC20InsufficientAllowance":
      return `Your ${inSide(ctx).symbol} allowance to Permit2 is too low. Trade again to approve it.`;
    case "Error": {
      const reason = String(args[0] ?? "");
      if (reason === "TRANSFER_FROM_FAILED" || reason === "STF") return `The ${inSide(ctx).symbol} transfer failed. Check your balance and try again.`;
      return `The trade was refused: ${reason}.`;
    }
    case "Panic":
      return `The trade failed inside a contract (panic code ${String(args[0])}).`;
    default:
      return `The trade was refused by the contract (${errorName}).`;
  }
}

/// A message for a failed quote, simulation or send, or undefined when the error is not a decodable revert (a
/// network error, say), in which case the caller falls back to the error's own text.
export function swapErrorMessage(e: unknown, ctx: SwapErrorContext): string | undefined {
  const r = decodeRevert(e);
  if (r.userRejected) return "You declined the request in your wallet.";
  if (r.errorName) return describeSwapError(r.errorName, r.args ?? [], ctx);
  if (r.reason) return describeSwapError("Error", [r.reason], ctx);
  if (r.signature) return `The trade was refused by the contract (unknown error ${r.signature}).`;
  return undefined;
}
