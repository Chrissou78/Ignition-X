import { formatUnits, type Abi } from "viem";
import { v2Abis } from "../../config/v2.generated";
import { decodeRevert } from "./factoryErrors";

// Reads a failed V2 staking, claim, distribute or vault call (a simulation before the wallet prompt, or a replay
// of a mined revert) as a sentence a staker can act on. A stake or an unstake reaches the escrow before it moves any
// tokens (the harvest), and a distribute reaches the PoolManager, so errors from all four contracts can come back
// through any of these calls; they are declared together here and decoded together. Pure, so it can be tested
// without a chain.

/** What the messages need to name amounts and tokens. */
export interface StakingErrorContext {
  tokenSymbol: string;
  pairSymbol: string;
  pairDecimals: number;
}

// The launch token's own ERC-20 errors (OpenZeppelin), which a stake's transferFrom can raise. The generated ABIs
// only list the protocol's contracts.
const TOKEN_ERRORS = [
  { type: "error", name: "ERC20InsufficientBalance", inputs: [{ name: "sender", type: "address" }, { name: "balance", type: "uint256" }, { name: "needed", type: "uint256" }] },
  { type: "error", name: "ERC20InsufficientAllowance", inputs: [{ name: "spender", type: "address" }, { name: "allowance", type: "uint256" }, { name: "needed", type: "uint256" }] },
] as const;

type AbiError = Extract<Abi[number], { type: "error" }>;
const errorsOf = (abi: readonly unknown[]) => (abi as readonly { type: string }[]).filter((x) => x.type === "error") as unknown as AbiError[];
const signature = (e: AbiError) => `${e.name}(${e.inputs.map((i) => i.type).join(",")})`;

/** The errors of the staking pool, the escrow and the creator vault, then the token's, without a repeated signature. */
function mergedErrors(): AbiError[] {
  const seen = new Set<string>();
  const out: AbiError[] = [];
  for (const e of [...errorsOf(v2Abis.stakingPool), ...errorsOf(v2Abis.escrow), ...errorsOf(v2Abis.creatorVault), ...(TOKEN_ERRORS as unknown as AbiError[])]) {
    if (seen.has(signature(e))) continue;
    seen.add(signature(e));
    out.push(e);
  }
  return out;
}

const ERRORS = mergedErrors();

/** Every error a V2 staking, vault or distribute call can come back with, for decoding. */
export const stakingErrorAbi = ERRORS as unknown as Abi;

// Each write is made with its contract's ABI plus every error above, so viem decodes a revert that came from a
// contract further down the call (the escrow's `PayoutOutOfGas` inside a stake, say) instead of showing a selector.
const withErrors = (abi: readonly unknown[]) => [...abi, ...ERRORS.filter((e) => !errorsOf(abi).some((x) => signature(x) === signature(e)))] as unknown as typeof abi;
export const v2StakingPoolAbi = withErrors(v2Abis.stakingPool) as typeof v2Abis.stakingPool;
export const v2EscrowAbi = withErrors(v2Abis.escrow) as typeof v2Abis.escrow;
export const v2CreatorVaultAbi = withErrors(v2Abis.creatorVault) as typeof v2Abis.creatorVault;

const amount = (raw: unknown, decimals: number) => {
  try {
    return Number(formatUnits(raw as bigint, decimals)).toLocaleString("en-US", { maximumFractionDigits: decimals <= 8 ? decimals : 6 });
  } catch {
    return String(raw);
  }
};

/// The sentence for one decoded error. An error not listed here is shown by its name rather than hidden.
export function describeStakingError(errorName: string, args: readonly unknown[], ctx: StakingErrorContext): string {
  switch (errorName) {
    case "StakersPayoutPending":
      return `Staking ${ctx.tokenSymbol} is unavailable for the moment. A payout of fees to stakers is blocked, and the pool refuses new stake while one is, so a newcomer cannot share in fees earned before they joined. Unstaking and claiming still work. Try again later.`;
    case "PayoutOutOfGas":
      return "The fee payout that runs first ran out of gas. Try again with a higher gas limit.";
    case "ZeroAmount":
      return "Enter an amount first.";
    case "InsufficientStake":
      return `You are trying to unstake more ${ctx.tokenSymbol} than you have staked.`;
    case "NotCreator":
      return "Only the creator of this launch can do that. If the vault was handed to another wallet, connect that wallet.";
    case "ZeroAddress":
      return "Enter a wallet address.";
    case "NotRegistered":
      return "This pool is not an Ignition X launch pool.";
    case "ReentrancyGuardReentrantCall":
      return "A payout is already in progress in this transaction. Try again.";
    case "TransferFailed":
      return `The ${ctx.pairSymbol} reward could not be sent to your wallet. If your wallet is a contract that cannot receive it, claim to another address instead.`;
    case "SafeERC20FailedOperation":
      return `A token transfer failed (${String(args[0])}). Check your balance and approval, and that the token's issuer has not blocked the transfer.`;
    case "ERC20InsufficientBalance":
      return `Your ${ctx.tokenSymbol} balance is too low: you have ${amount(args[1], 18)} and need ${amount(args[2], 18)}.`;
    case "ERC20InsufficientAllowance":
      return `The staking pool is not approved for enough ${ctx.tokenSymbol}: ${amount(args[1], 18)} approved, ${amount(args[2], 18)} needed. Approve the amount and try again.`;
    case "NotEscrow":
    case "NotFactory":
    case "NotHook":
    case "NotPoolManager":
    case "AlreadyInitialized":
    case "BadValue":
    case "RenounceDisabled":
      return `The contract refused the call (${errorName}). This one is not meant to be called from a wallet.`;
    case "Error": {
      const reason = String(args[0] ?? "");
      return `The transaction was refused: ${reason}.`;
    }
    case "Panic":
      return `The transaction failed inside a contract (panic code ${String(args[0])}).`;
    default:
      return `The transaction was refused by the contract (${errorName}).`;
  }
}

/// A message for a failed staking-side call, or undefined when the error is not a decodable revert (a network
/// error, say), in which case the caller falls back to the error's own text.
export function stakingErrorMessage(e: unknown, ctx: StakingErrorContext): string | undefined {
  const r = decodeRevert(e);
  if (r.userRejected) return "You declined the request in your wallet.";
  if (r.errorName) return describeStakingError(r.errorName, r.args ?? [], ctx);
  if (r.reason) return describeStakingError("Error", [r.reason], ctx);
  if (r.signature) return `The transaction was refused by the contract (unknown error ${r.signature}).`;
  return undefined;
}
