import { formatUnits } from "viem";
import { MESSAGES } from "./createParams";

// Reads a failed `createToken` (a simulation before the wallet prompt, or a replay of a mined revert) as a
// sentence a creator can act on. viem's own `shortMessage` for a custom error is only 'The contract function
// "createToken" reverted.', so the factory's error name and arguments are taken from the decoded error instead.
// Pure, so it can be tested without a chain.

/** The error name and arguments of the revert inside a viem error, when there is one. */
export interface DecodedRevert {
  errorName?: string;
  args?: readonly unknown[];
  /** The string of a plain `revert("...")`. */
  reason?: string;
  /** The 4-byte selector, when the error is not in the ABI. */
  signature?: string;
  /** The user closed the wallet prompt. */
  userRejected?: boolean;
}

/// viem wraps a revert as ContractFunctionExecutionError -> ContractFunctionRevertedError, whose `data` is the
/// decoded custom error. `walk` visits the cause chain, and the name is compared rather than using instanceof
/// so a second copy of viem in the bundle cannot defeat it.
export function decodeRevert(e: unknown): DecodedRevert {
  const err = e as { walk?: (pred: (x: unknown) => boolean) => unknown } | null;
  if (typeof err?.walk !== "function") return {};
  const named = (n: string) => (x: unknown) => (x as { name?: string } | null)?.name === n;
  if (err.walk(named("UserRejectedRequestError"))) return { userRejected: true };
  const hit = err.walk(named("ContractFunctionRevertedError")) as
    | { data?: { errorName?: string; args?: readonly unknown[] }; reason?: string; signature?: string }
    | null;
  if (!hit) return {};
  return { errorName: hit.data?.errorName, args: hit.data?.args, reason: hit.reason, signature: hit.signature };
}

const tokens = (raw: unknown) => {
  try {
    return Number(formatUnits(raw as bigint, 18)).toLocaleString("en-US", { maximumFractionDigits: 0 });
  } catch {
    return String(raw);
  }
};

/// The sentence for one of LaunchFactoryV2's errors (and the few the hook raises through it). `now` is Unix
/// seconds, used for the cooldown. An error not listed here is shown by its name rather than hidden.
export function describeFactoryError(errorName: string, args: readonly unknown[] = [], now: number = Math.floor(Date.now() / 1000)): string {
  switch (errorName) {
    case "TickerTaken":
      return MESSAGES.tickerTaken;
    case "InvalidTicker":
      return MESSAGES.ticker;
    case "CooldownActive": {
      const remaining = Number(args[0] as bigint) - now;
      return remaining > 0 ? MESSAGES.cooldown(remaining) : "The launch cooldown has just ended. Try again.";
    }
    case "WrongValue":
      return "The amount of ETH sent does not match the creation fee plus any ETH first buy. Reload the page and try again.";
    case "PairNotEnabled":
      return "This pair is not open for launches right now. Choose another.";
    case "OracleUnavailable":
      return "The pair's price cannot be read right now. Try again in a few minutes, or choose another pair.";
    case "OracleTooThin":
      return "The pair's price reference has too little liquidity to price a launch right now. Try again later or choose another pair.";
    case "PriceOutOfRange":
      return "The pair's price is outside the range a launch can start from. Choose another pair.";
    case "InvalidWhitelistEntry":
      return `${String(args[0])} cannot be whitelisted: the whitelist takes wallets only, not contracts, routers or the zero address.`;
    case "DuplicateWhitelistEntry":
      return `${String(args[0])} is in the whitelist more than once.`;
    case "WhitelistTooLong":
      return MESSAGES.whitelistTooLong;
    case "CreatorTaxTooHigh":
      return MESSAGES.tax;
    case "StealthTooLong":
      return MESSAGES.stealth;
    case "InsufficientOutput":
      return `The first buy would return ${tokens(args[0])} tokens, less than the ${tokens(args[1])} your slippage allows. Raise the slippage or try again.`;
    case "FirstBuyNotFilled":
      return "The first buy could not be filled in full by the launch range. Lower the amount.";
    case "MinOutWithoutFirstBuy":
      return "A minimum output was set with no first buy. Reload the page and try again.";
    case "V1LookupOutOfGas":
      return "The ticker check ran out of gas. Try again with a higher gas limit.";
    case "FeeTransferFailed":
      return "The creation fee could not be paid. Try again shortly.";
    default:
      return `The launch was refused by the contract (${errorName}).`;
  }
}

/// A message for a failed launch call, or undefined when the error is not a decodable revert (a network error,
/// say), in which case the caller falls back to the error's own text.
export function factoryErrorMessage(e: unknown, now?: number): string | undefined {
  const r = decodeRevert(e);
  // viem decodes a plain revert("...") and a Panic as the built-in errors Error(string) and Panic(uint256).
  if (r.errorName === "Error" && typeof r.args?.[0] === "string") return `The launch was refused: ${r.args[0]}.`;
  if (r.errorName === "Panic") return `The launch failed inside the contract (panic code ${String(r.args?.[0])}).`;
  if (r.userRejected) return "You declined the request in your wallet.";
  if (r.errorName) return describeFactoryError(r.errorName, r.args, now);
  if (r.reason) return `The launch was refused: ${r.reason}.`;
  if (r.signature) return `The launch was refused by the contract (unknown error ${r.signature}).`;
  return undefined;
}
