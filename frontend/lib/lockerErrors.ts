// The lockers' own refusals, in words. viem names a custom error when the ABI declares it, so a reverted
// simulation carries e.g. `StillLocked` rather than raw revert data. Covers both TokenLocker (V1) and TokenLockerV2.
export const LOCKER_ERRORS: Record<string, string> = {
  ZeroAmount: "Enter an amount above zero.",
  ZeroAddress: "Choose a token first.",
  UnlockInPast: "The unlock date must be in the future.",
  StakingPoolTokenMismatch: "The staking pool found for this token does not stake this token, so the lock cannot use it.",
  IncorrectLockFee: "The lock fee changed; reload the page and try again.",
  InvalidTrancheCount: "Choose between 1 and 60 parts.",
  ZeroInterval: "Set the days between parts above zero.",
  AmountTooSmall: "The amount is too small to split into that many parts.",
  // TokenLockerV2
  NotOurPool: "That staking pool does not belong to this token, so the lock cannot use it.",
  UnknownPositionManager: "That position manager is not supported (only Uniswap V3 and V4 positions can be locked).",
  NothingToClaim: "There is nothing to claim yet.",
  StillLocked: "This lock has not reached its unlock date yet.",
  NotLockOwner: "Only the wallet that created this lock can do that.",
  AlreadyWithdrawn: "This lock has already been withdrawn.",
  LockNotFound: "That lock does not exist.",
  UnexpectedEth: "This action does not take a payment.",
};

export const RECEIPT_TIMEOUT_MS = 3 * 60_000;

/** A failed approve/lock/claim/unlock turned into a sentence the user can act on. */
export function lockerTxProblem(err: any, what: string): string {
  if (err?.name === "WaitForTransactionReceiptTimeoutError") {
    return `The ${what} was not seen on chain after 3 minutes. Check your wallet's activity (it may not have been sent), then try again.`;
  }
  const errorName = err?.walk?.((e: any) => e?.data?.errorName)?.data?.errorName as string | undefined;
  if (errorName && LOCKER_ERRORS[errorName]) return LOCKER_ERRORS[errorName];
  return err?.shortMessage ?? err?.message?.split("\n")[0] ?? `The ${what} failed.`;
}
