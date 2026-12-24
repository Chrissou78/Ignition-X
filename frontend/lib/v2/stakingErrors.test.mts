// Run: cd frontend && npx tsx lib/v2/stakingErrors.test.mts
import { readFileSync } from "node:fs";
import {
  BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, UserRejectedRequestError,
  encodeErrorResult, type Abi,
} from "viem";
import { describeStakingError, stakingErrorAbi, stakingErrorMessage, v2CreatorVaultAbi, v2EscrowAbi, v2StakingPoolAbi, type StakingErrorContext } from "./stakingErrors.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const ctx: StakingErrorContext = { tokenSymbol: "FXA", pairSymbol: "USDG", pairDecimals: 6 };
const enc = (errorName: string, args: unknown[] = []) => encodeErrorResult({ abi: stakingErrorAbi, errorName, args } as never);
// A real viem failure as simulateContract raises it: the revert data decoded against the ABI the call was made
// with, wrapped in ContractFunctionExecutionError.
function revert(abi: readonly unknown[], functionName: string, data: `0x${string}`) {
  const cause = new ContractFunctionRevertedError({ abi: abi as Abi, data, functionName });
  return new ContractFunctionExecutionError(cause, { abi: abi as Abi, functionName, args: [] });
}
const errorNames = (abi: readonly unknown[]) =>
  new Set((abi as readonly { type: string; name?: string }[]).filter((x) => x.type === "error").map((x) => x.name));

// --- Every error the contracts declare is decodable and has a sentence ---------------------------------------------
{
  const dir = new URL("../../../v2/contracts/", import.meta.url);
  const declared = new Set<string>();
  for (const f of ["StakingPoolV2.sol", "CreatorVaultV2.sol", "FeeEscrowV2.sol", "RewardReceiverBase.sol"]) {
    const src = readFileSync(new URL(f, dir), "utf8");
    for (const m of src.matchAll(/^\s*error (\w+)\(/gm)) declared.add(m[1]);
  }
  const inAbi = errorNames(stakingErrorAbi);
  check("the contract sources declare the errors this test expects", declared.has("StakersPayoutPending") && declared.has("PayoutOutOfGas") && declared.has("NotCreator") && declared.size >= 15, [...declared].join(","));
  check("every declared error is in the decoding ABI", [...declared].every((n) => inAbi.has(n)), [...declared].filter((n) => !inAbi.has(n)).join(","));
  const generic = /was refused by the contract \(/;
  const unmapped = [...declared].filter((n) => generic.test(describeStakingError(n, [], ctx)));
  check("every declared error has its own sentence", unmapped.length === 0, unmapped.join(","));
  // The pool's own ABI carries the escrow's errors, since a stake's harvest can revert with them.
  const poolErrors = errorNames(v2StakingPoolAbi);
  check("the staking pool's write ABI decodes the escrow's PayoutOutOfGas and the token's allowance error", poolErrors.has("PayoutOutOfGas") && poolErrors.has("ERC20InsufficientAllowance"));
  const escrowErrors = errorNames(v2EscrowAbi);
  check("the escrow's write ABI decodes the receivers' errors (a payout reaches them)", escrowErrors.has("NotCreator") && escrowErrors.has("StakersPayoutPending") && escrowErrors.has("TransferFailed"));
  check("the vault's write ABI decodes NotCreator", errorNames(v2CreatorVaultAbi).has("NotCreator"));
  const sigs = (stakingErrorAbi as readonly { type: string; name?: string; inputs?: { type: string }[] }[])
    .filter((x) => x.type === "error")
    .map((x) => `${x.name}(${x.inputs?.map((i) => i.type).join(",")})`);
  check("the merged ABI has no repeated signature", new Set(sigs).size === sigs.length);
}

// --- The brief's cases, from real viem errors -----------------------------------------------------------------------
{
  const pending = stakingErrorMessage(revert(v2StakingPoolAbi, "stake", enc("StakersPayoutPending")), ctx) ?? "";
  check("StakersPayoutPending says staking is unavailable and that unstake and claim still work", /unavailable/.test(pending) && /Unstaking and claiming still work/.test(pending) && /FXA/.test(pending), pending);

  const gas = stakingErrorMessage(revert(v2StakingPoolAbi, "stake", enc("PayoutOutOfGas")), ctx) ?? "";
  check("PayoutOutOfGas asks for more gas", /ran out of gas/.test(gas) && /higher gas limit/.test(gas), gas);

  const zero = stakingErrorMessage(revert(v2StakingPoolAbi, "stake", enc("ZeroAmount")), ctx) ?? "";
  check("ZeroAmount", zero === "Enter an amount first.", zero);

  const insufficient = stakingErrorMessage(revert(v2StakingPoolAbi, "unstake", enc("InsufficientStake")), ctx) ?? "";
  check("InsufficientStake names the token", /more FXA than you have staked/.test(insufficient), insufficient);

  const notCreator = stakingErrorMessage(revert(v2CreatorVaultAbi, "claim", enc("NotCreator")), ctx) ?? "";
  check("NotCreator", /Only the creator/.test(notCreator) && /handed to another wallet/.test(notCreator), notCreator);

  const zeroAddr = stakingErrorMessage(revert(v2CreatorVaultAbi, "setCreator", enc("ZeroAddress")), ctx) ?? "";
  check("ZeroAddress on a hand-over", /Enter a wallet address/.test(zeroAddr), zeroAddr);

  const notReg = stakingErrorMessage(revert(v2EscrowAbi, "distribute", enc("NotRegistered")), ctx) ?? "";
  check("NotRegistered on distribute", /not an Ignition X launch pool/.test(notReg), notReg);

  const failed = stakingErrorMessage(revert(v2StakingPoolAbi, "claim", enc("TransferFailed")), ctx) ?? "";
  check("TransferFailed names the pair token", /USDG reward could not be sent/.test(failed), failed);

  const bal = stakingErrorMessage(revert(v2StakingPoolAbi, "stake", enc("ERC20InsufficientBalance", ["0x" + "11".repeat(20), 5n * 10n ** 18n, 7n * 10n ** 18n])), ctx) ?? "";
  check("a short balance names both amounts in the token's 18 decimals", /you have 5 and need 7/.test(bal) && /FXA/.test(bal), bal);

  const allow = stakingErrorMessage(revert(v2StakingPoolAbi, "stake", enc("ERC20InsufficientAllowance", ["0x" + "22".repeat(20), 1n * 10n ** 18n, 3n * 10n ** 18n])), ctx) ?? "";
  check("a short allowance names both amounts", /1 approved, 3 needed/.test(allow), allow);

  const safe = stakingErrorMessage(revert(v2CreatorVaultAbi, "claim", enc("SafeERC20FailedOperation", ["0x" + "33".repeat(20)])), ctx) ?? "";
  check("SafeERC20FailedOperation names the token address", /0x3333333333333333333333333333333333333333/i.test(safe) && /issuer/.test(safe), safe);
}

// --- Fallbacks ---------------------------------------------------------------------------------------------------------
check("an unmapped error is shown by name", describeStakingError("SomethingNew", [], ctx) === "The transaction was refused by the contract (SomethingNew).");
check("a user rejection in the wallet", stakingErrorMessage(new BaseError("denied", { cause: new UserRejectedRequestError(new Error("no")) }), ctx) === "You declined the request in your wallet.");
check("a network error is not a decodable revert", stakingErrorMessage(new Error("fetch failed"), ctx) === undefined && stakingErrorMessage(undefined, ctx) === undefined);
{
  const plain = encodeErrorResult({ abi: [{ type: "error", name: "Error", inputs: [{ type: "string" }] }], errorName: "Error", args: ["nope"] });
  check("a revert string is passed on", stakingErrorMessage(revert(v2StakingPoolAbi, "claim", plain), ctx) === "The transaction was refused: nope.");
  const unknownTop = stakingErrorMessage(revert(v2StakingPoolAbi, "claim", "0xdeadbeef"), ctx) ?? "";
  check("an unknown selector is named", /unknown error 0xdeadbeef/.test(unknownTop), unknownTop);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll staking error checks passed.");
