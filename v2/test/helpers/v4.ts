// Helpers for testing the V2 hook against a real Uniswap V4 PoolManager.
//
// Everything here goes through the real v4-core contracts (PoolManager, PoolSwapTest,
// PoolModifyLiquidityTest) rather than mocks, because the bugs a hook can have are almost all in
// how its deltas combine with the PoolManager's own accounting.

// TickMath.MIN_SQRT_PRICE / MAX_SQRT_PRICE, and the extreme price limits a swap may pass. Uniswap's
// own V4Router hard-codes these, so through real routers a swap only stops early when it runs out
// of liquidity, which is exactly the case the hook's full-fill check exists for.
export const MIN_SQRT_PRICE = 4295128739n;
export const MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342n;
export const MIN_PRICE_LIMIT = MIN_SQRT_PRICE + 1n;
export const MAX_PRICE_LIMIT = MAX_SQRT_PRICE - 1n;

// beforeInitialize | beforeAddLiquidity | beforeRemoveLiquidity | beforeSwap | afterSwap |
// beforeSwapReturnDelta | afterSwapReturnDelta, as the low 14 bits of the hook's address.
export const HOOK_FLAGS = 0x2accn;
export const ALL_HOOK_MASK = (1n << 14n) - 1n;

export const TICK_SPACING = 200;
export const TOTAL_SUPPLY = 10n ** 27n;

// V1's ETH-calibrated single-sided range, mirrored for the two sort orders. The pool starts at the
// token's edge of the range, so the whole position is the launched token and nothing else.
export const RANGE = {
  tokenIsCurrency1: { tickLower: 46000, tickUpper: 206800, initTick: 206800 },
  tokenIsCurrency0: { tickLower: -206800, tickUpper: -46000, initTick: -206800 },
};

export const NATIVE = "0x0000000000000000000000000000000000000000";

export type PoolKey = {
  currency0: string;
  currency1: string;
  fee: number;
  tickSpacing: number;
  hooks: string;
};

export function lt(a: string, b: string): boolean {
  return BigInt(a) < BigInt(b);
}

/// PoolKey for a launched token against a pair token; native ETH is the zero address and so always
/// sorts first.
export function buildKey(token: string, pair: string, hooks: string): { key: PoolKey; tokenIsCurrency0: boolean } {
  const tokenIsCurrency0 = lt(token, pair);
  const [currency0, currency1] = tokenIsCurrency0 ? [token, pair] : [pair, token];
  return { key: { currency0, currency1, fee: 0, tickSpacing: TICK_SPACING, hooks }, tokenIsCurrency0 };
}

export function poolId(ethers: any, key: PoolKey): string {
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["address", "address", "uint24", "int24", "address"],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    ),
  );
}

/// Current sqrtPriceX96 of a pool, read straight from PoolManager storage the way StateLibrary does
/// (pools mapping at slot 6, slot0 is the first word, price in its low 160 bits).
export async function getSqrtPrice(ethers: any, pm: any, id: string): Promise<bigint> {
  const slot = ethers.keccak256(ethers.concat([id, ethers.toBeHex(6, 32)]));
  const word = await pm.getFunction("extsload(bytes32)")(slot);
  return BigInt(word) & ((1n << 160n) - 1n);
}

/// The ERC-6909 id of a currency in the PoolManager.
export function currencyId(currency: string): bigint {
  return BigInt(currency);
}

/// Swap params with the extreme price limit for the direction. Negative = exact in.
export function swapParams(zeroForOne: boolean, amountSpecified: bigint) {
  return { zeroForOne, amountSpecified, sqrtPriceLimitX96: zeroForOne ? MIN_PRICE_LIMIT : MAX_PRICE_LIMIT };
}

export const SETTLE_WITH_TOKENS = { takeClaims: false, settleUsingBurn: false };

export async function deployV4(ethers: any, owner: string) {
  const pm = await ethers.deployContract("PoolManager", [owner]);
  const pmAddress = await pm.getAddress();
  const swapRouter = await ethers.deployContract("PoolSwapTest", [pmAddress]);
  const liqRouter = await ethers.deployContract("PoolModifyLiquidityTest", [pmAddress]);
  return { pm, pmAddress, swapRouter, liqRouter };
}

/// Mine a CREATE2 salt so the deployed address carries `flags` in its low 14 bits (brief §4). The
/// expected number of tries for a 14-bit target is 16,384.
export async function mineHookSalt(
  ethers: any,
  deployer: string,
  initCode: string,
  flags: bigint = HOOK_FLAGS,
): Promise<{ salt: string; address: string }> {
  const initCodeHash = ethers.keccak256(initCode);
  for (let i = 0n; i < 1_000_000n; i++) {
    const salt = ethers.toBeHex(i, 32);
    const address = ethers.getCreate2Address(deployer, salt, initCodeHash);
    if ((BigInt(address) & ALL_HOOK_MASK) === flags && (await ethers.provider.getCode(address)) === "0x") {
      return { salt, address };
    }
  }
  throw new Error("no salt found");
}

/// Deploy IgnitionXHook at a mined address through a CREATE2 deployer, as production does through the
/// Arachnid deployer. `hookDeployer` is the account allowed to wire it (and its first owner).
export async function deployHook(ethers: any, pmAddress: string, hookDeployer: string) {
  const create2 = await ethers.deployContract("TestCreate2Deployer");
  const create2Address = await create2.getAddress();
  const factory = await ethers.getContractFactory("IgnitionXHook");
  const tx = await factory.getDeployTransaction(pmAddress, hookDeployer);
  const { salt, address } = await mineHookSalt(ethers, create2Address, tx.data);
  await (await create2.deploy(salt, tx.data)).wait();
  return ethers.getContractAt("IgnitionXHook", address);
}

/// The interface of v4-core's CustomRevert.WrappedError, which the PoolManager uses to wrap every
/// revert coming out of a hook callback.
export const WRAPPED_ERROR = "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)";
