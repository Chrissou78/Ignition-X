// Mining the CREATE2 salt that gives IgnitionXHook its address. A V4 hook's permissions are read from
// the low 14 bits of its address, so the hook can only be deployed where those bits spell out exactly
// the callbacks it implements (brief §4). This lives with the deploy scripts because it is production
// code; the tests import it from here so they mine the same way the mainnet deploy will.

// beforeInitialize | beforeAddLiquidity | beforeRemoveLiquidity | beforeSwap | afterSwap |
// beforeSwapReturnDelta | afterSwapReturnDelta, as the low 14 bits of the hook's address.
export const HOOK_FLAGS = 0x2accn;
export const ALL_HOOK_MASK = (1n << 14n) - 1n;

/// The expected number of tries for a 14-bit target is 16,384; a million leaves no realistic chance
/// of giving up on a salt that exists.
const MAX_TRIES = 1_000_000n;

/// Mine a CREATE2 salt so the address `deployer` would create from `initCode` carries `flags` in its
/// low 14 bits, and has no code yet. Salts are tried from zero upwards, so for a given deployer and
/// init code the result is deterministic: the fork rehearsal predicts the mainnet hook address as long
/// as the deploying EOA and the build are the same.
export async function mineHookSalt(
  ethers: any,
  deployer: string,
  initCode: string,
  flags: bigint = HOOK_FLAGS,
): Promise<{ salt: string; address: string }> {
  const initCodeHash = ethers.keccak256(initCode);
  for (let i = 0n; i < MAX_TRIES; i++) {
    const salt = ethers.toBeHex(i, 32);
    const address = ethers.getCreate2Address(deployer, salt, initCodeHash);
    // A matching address that already has code is skipped: CREATE2 to an occupied address fails, and the
    // Arachnid deployer reverts the whole transaction when it does. (If the address is taken after
    // mining, by someone replaying our calldata, lib/stack.ts adopts the identical hook found there.)
    if ((BigInt(address) & ALL_HOOK_MASK) === flags && (await ethers.provider.getCode(address)) === "0x") {
      return { salt, address };
    }
  }
  throw new Error("no hook salt found in " + MAX_TRIES + " tries");
}
