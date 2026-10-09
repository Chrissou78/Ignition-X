export const erc20Abi = [
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "burn", stateMutability: "nonpayable", inputs: [{ name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

export const swapRouter02Abi = [
  { type: "function", name: "exactInputSingle", stateMutability: "payable", inputs: [{ name: "params", type: "tuple", components: [{ name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" }, { name: "fee", type: "uint24" }, { name: "recipient", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "amountOutMinimum", type: "uint256" }, { name: "sqrtPriceLimitX96", type: "uint160" }] }], outputs: [{ name: "amountOut", type: "uint256" }] },
] as const;

export const disperseAbi = [
  { type: "function", name: "flatFee", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "disperseEther", stateMutability: "payable", inputs: [{ name: "recipients", type: "address[]" }, { name: "amounts", type: "uint256[]" }], outputs: [] },
  { type: "function", name: "disperseToken", stateMutability: "payable", inputs: [{ name: "token", type: "address" }, { name: "recipients", type: "address[]" }, { name: "amounts", type: "uint256[]" }], outputs: [] },
  { type: "function", name: "accruedFee", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "claimFee", stateMutability: "nonpayable", inputs: [], outputs: [] },
  // Owner surface — DisperseFee is plain single-step Ownable (no
  // pendingOwner/acceptOwnership, unlike the Ownable2Step contracts below).
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "transferOwnership", stateMutability: "nonpayable", inputs: [{ name: "newOwner", type: "address" }], outputs: [] },
  { type: "function", name: "renounceOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "feeRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "setFeeRecipient", stateMutability: "nonpayable", inputs: [{ name: "newRecipient", type: "address" }], outputs: [] },
  { type: "function", name: "setFlatFee", stateMutability: "nonpayable", inputs: [{ name: "newFee", type: "uint256" }], outputs: [] },
  { type: "function", name: "transferGasLimit", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "setTransferGasLimit", stateMutability: "nonpayable", inputs: [{ name: "newLimit", type: "uint256" }], outputs: [] },
  { type: "event", name: "FeeAccrued", inputs: [{ name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "FeeClaimed", inputs: [{ name: "amount", type: "uint256", indexed: false }, { name: "caller", type: "address", indexed: true }], anonymous: false },
] as const;

export const quoterAbi = [
  { type: "function", name: "quoteExactInputSingle", stateMutability: "nonpayable", inputs: [{ name: "params", type: "tuple", components: [{ name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "fee", type: "uint24" }, { name: "sqrtPriceLimitX96", type: "uint160" }] }], outputs: [{ name: "amountOut", type: "uint256" }, { name: "sqrtPriceX96After", type: "uint160" }, { name: "initializedTicksCrossed", type: "uint32" }, { name: "gasEstimate", type: "uint256" }] },
  { type: "function", name: "quoteExactInput", stateMutability: "nonpayable", inputs: [{ name: "path", type: "bytes" }, { name: "amountIn", type: "uint256" }], outputs: [{ name: "amountOut", type: "uint256" }, { name: "sqrtPriceX96AfterList", type: "uint160[]" }, { name: "initializedTicksCrossedList", type: "uint32[]" }, { name: "gasEstimate", type: "uint256" }] },
] as const;

export const swapRouterAbi = [
  { type: "function", name: "exactInputSingle", stateMutability: "payable", inputs: [{ name: "params", type: "tuple", components: [{ name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" }, { name: "fee", type: "uint24" }, { name: "recipient", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "amountOutMinimum", type: "uint256" }, { name: "sqrtPriceLimitX96", type: "uint160" }] }], outputs: [{ name: "amountOut", type: "uint256" }] },
] as const;

export const factoryAbi = [
  { type: "function", name: "getPool", stateMutability: "view", inputs: [{ name: "tokenA", type: "address" }, { name: "tokenB", type: "address" }, { name: "fee", type: "uint24" }], outputs: [{ name: "pool", type: "address" }] },
] as const;

export const poolAbi = [
  { type: "function", name: "token0", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "token1", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "fee", stateMutability: "view", inputs: [], outputs: [{ type: "uint24" }] },
  { type: "function", name: "slot0", stateMutability: "view", inputs: [], outputs: [{ name: "sqrtPriceX96", type: "uint160" }, { name: "tick", type: "int24" }, { name: "observationIndex", type: "uint16" }, { name: "observationCardinality", type: "uint16" }, { name: "observationCardinalityNext", type: "uint16" }, { name: "feeProtocol", type: "uint8" }, { name: "unlocked", type: "bool" }] },
  { type: "function", name: "liquidity", stateMutability: "view", inputs: [], outputs: [{ type: "uint128" }] },
] as const;

export const positionManagerAbi = [
  { type: "function", name: "mint", stateMutability: "payable", inputs: [{ name: "params", type: "tuple", components: [{ name: "token0", type: "address" }, { name: "token1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickLower", type: "int24" }, { name: "tickUpper", type: "int24" }, { name: "amount0Desired", type: "uint256" }, { name: "amount1Desired", type: "uint256" }, { name: "amount0Min", type: "uint256" }, { name: "amount1Min", type: "uint256" }, { name: "recipient", type: "address" }, { name: "deadline", type: "uint256" }] }], outputs: [{ name: "tokenId", type: "uint256" }, { name: "liquidity", type: "uint128" }, { name: "amount0", type: "uint256" }, { name: "amount1", type: "uint256" }] },
  { type: "function", name: "createAndInitializePoolIfNecessary", stateMutability: "payable", inputs: [{ name: "token0", type: "address" }, { name: "token1", type: "address" }, { name: "fee", type: "uint24" }, { name: "sqrtPriceX96", type: "uint160" }], outputs: [{ name: "pool", type: "address" }] },
  { type: "function", name: "collect", stateMutability: "payable", inputs: [{ name: "params", type: "tuple", components: [{ name: "tokenId", type: "uint256" }, { name: "recipient", type: "address" }, { name: "amount0Max", type: "uint128" }, { name: "amount1Max", type: "uint128" }] }], outputs: [{ name: "amount0", type: "uint256" }, { name: "amount1", type: "uint256" }] },
  // Standard NonfungiblePositionManager surface — no custom contract needed,
  // this is the real Uniswap V3 NFT every LP position already mints into.
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "tokenOfOwnerByIndex", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "index", type: "uint256" }], outputs: [{ name: "", type: "uint256" }] },
  {
    type: "function", name: "positions", stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [
      { name: "nonce", type: "uint96" }, { name: "operator", type: "address" },
      { name: "token0", type: "address" }, { name: "token1", type: "address" }, { name: "fee", type: "uint24" },
      { name: "tickLower", type: "int24" }, { name: "tickUpper", type: "int24" }, { name: "liquidity", type: "uint128" },
      { name: "feeGrowthInside0LastX128", type: "uint256" }, { name: "feeGrowthInside1LastX128", type: "uint256" },
      { name: "tokensOwed0", type: "uint128" }, { name: "tokensOwed1", type: "uint128" },
    ],
  },
  { type: "function", name: "decreaseLiquidity", stateMutability: "payable", inputs: [{ name: "params", type: "tuple", components: [{ name: "tokenId", type: "uint256" }, { name: "liquidity", type: "uint128" }, { name: "amount0Min", type: "uint256" }, { name: "amount1Min", type: "uint256" }, { name: "deadline", type: "uint256" }] }], outputs: [{ name: "amount0", type: "uint256" }, { name: "amount1", type: "uint256" }] },
  { type: "function", name: "burn", stateMutability: "payable", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [] },
] as const;

export const v4PoolManagerAbi = [
  { type: "function", name: "initialize", stateMutability: "nonpayable", inputs: [{ name: "key", type: "tuple", components: [{ name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] }, { name: "sqrtPriceX96", type: "uint160" }], outputs: [{ name: "tick", type: "int24" }] },
] as const;

export const v4PositionManagerAbi = [
  { type: "function", name: "modifyLiquidities", stateMutability: "payable", inputs: [{ name: "unlockData", type: "bytes" }, { name: "deadline", type: "uint256" }], outputs: [] },
] as const;

export const v4StateViewAbi = [
  { type: "function", name: "getSlot0", stateMutability: "view", inputs: [{ name: "poolId", type: "bytes32" }], outputs: [{ name: "sqrtPriceX96", type: "uint160" }, { name: "tick", type: "int24" }, { name: "protocolFee", type: "uint24" }, { name: "lpFee", type: "uint24" }] },
  { type: "function", name: "getLiquidity", stateMutability: "view", inputs: [{ name: "poolId", type: "bytes32" }], outputs: [{ name: "liquidity", type: "uint128" }] },
] as const;

export const permit2Abi = [
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "token", type: "address" }, { name: "spender", type: "address" }], outputs: [{ name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "spender", type: "address" }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }], outputs: [] },
] as const;

export const platformFeeRouterAbi = [
  { type: "function", name: "swapFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "swapExactETHForToken", stateMutability: "payable", inputs: [{ name: "tokenOut", type: "address" }, { name: "fee", type: "uint24" }, { name: "amountOutMinimum", type: "uint256" }, { name: "sqrtPriceLimitX96", type: "uint160" }, { name: "weth", type: "address" }], outputs: [{ name: "netOut", type: "uint256" }] },
  { type: "function", name: "swapExactTokenForETH", stateMutability: "nonpayable", inputs: [{ name: "tokenIn", type: "address" }, { name: "fee", type: "uint24" }, { name: "amountIn", type: "uint256" }, { name: "amountOutMinimum", type: "uint256" }, { name: "sqrtPriceLimitX96", type: "uint160" }, { name: "weth", type: "address" }], outputs: [{ name: "netOut", type: "uint256" }] },
] as const;

export const wethAbi = [
  { type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "wad", type: "uint256" }], outputs: [] },
] as const;

export const platformFeeRouterV2Abi = [
  { type: "function", name: "swapFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "swapExactETHForToken", stateMutability: "payable", inputs: [{ name: "tokenOut", type: "address" }, { name: "fee", type: "uint24" }, { name: "amountOutMinimum", type: "uint256" }, { name: "feeLiquidationPath", type: "bytes" }, { name: "feeAmountOutMinimum", type: "uint256" }], outputs: [{ name: "netOut", type: "uint256" }] },
  { type: "function", name: "swapExactTokenForETH", stateMutability: "nonpayable", inputs: [{ name: "tokenIn", type: "address" }, { name: "fee", type: "uint24" }, { name: "amountIn", type: "uint256" }, { name: "amountOutMinimum", type: "uint256" }], outputs: [{ name: "netOut", type: "uint256" }] },
  { type: "function", name: "swapExactETHForTokenMultihop", stateMutability: "payable", inputs: [{ name: "path", type: "bytes" }, { name: "amountOutMinimum", type: "uint256" }, { name: "feeLiquidationPath", type: "bytes" }, { name: "feeAmountOutMinimum", type: "uint256" }], outputs: [{ name: "netOut", type: "uint256" }] },
  { type: "function", name: "swapExactTokenForETHMultihop", stateMutability: "nonpayable", inputs: [{ name: "path", type: "bytes" }, { name: "tokenIn", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "amountOutMinimum", type: "uint256" }], outputs: [{ name: "netOut", type: "uint256" }] },
  { type: "function", name: "swapExactTokenForTokenMultihop", stateMutability: "nonpayable", inputs: [{ name: "path", type: "bytes" }, { name: "tokenIn", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "amountOutMinimum", type: "uint256" }, { name: "feeLiquidationPath", type: "bytes" }, { name: "feeAmountOutMinimum", type: "uint256" }], outputs: [{ name: "netOut", type: "uint256" }] },
  { type: "function", name: "accruedFees", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "claimFees", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }], outputs: [] },
  // Owner surface — Ownable2Step (transferOwnership/acceptOwnership two-step,
  // plus the inherited single-tx renounceOwnership).
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pendingOwner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "transferOwnership", stateMutability: "nonpayable", inputs: [{ name: "newOwner", type: "address" }], outputs: [] },
  { type: "function", name: "acceptOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "renounceOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "feeRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "setFeeRecipient", stateMutability: "nonpayable", inputs: [{ name: "newRecipient", type: "address" }], outputs: [] },
  { type: "function", name: "setSwapFeeBps", stateMutability: "nonpayable", inputs: [{ name: "newFeeBps", type: "uint256" }], outputs: [] },
  { type: "function", name: "rescueERC20", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "rescueETH", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "event", name: "FeesAccrued", inputs: [{ name: "token", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "FeesClaimed", inputs: [{ name: "token", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }, { name: "caller", type: "address", indexed: true }], anonymous: false },
] as const;

export const liquidityFeeRouterAbi = [
  { type: "function", name: "liquidityFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "mintWithFee", stateMutability: "payable", inputs: [{ name: "params", type: "tuple", components: [{ name: "token0", type: "address" }, { name: "token1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickLower", type: "int24" }, { name: "tickUpper", type: "int24" }, { name: "amount0Desired", type: "uint256" }, { name: "amount1Desired", type: "uint256" }, { name: "amount0Min", type: "uint256" }, { name: "amount1Min", type: "uint256" }, { name: "recipient", type: "address" }, { name: "deadline", type: "uint256" }] }, { name: "isEthSide0", type: "bool" }], outputs: [{ name: "tokenId", type: "uint256" }, { name: "liquidity", type: "uint128" }, { name: "amount0", type: "uint256" }, { name: "amount1", type: "uint256" }] },
  { type: "function", name: "accruedFees", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "claimFees", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }], outputs: [] },
  // Owner surface — Ownable2Step, same pattern as PlatformFeeRouterV2 above.
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pendingOwner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "transferOwnership", stateMutability: "nonpayable", inputs: [{ name: "newOwner", type: "address" }], outputs: [] },
  { type: "function", name: "acceptOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "renounceOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "feeRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "setFeeRecipient", stateMutability: "nonpayable", inputs: [{ name: "newRecipient", type: "address" }], outputs: [] },
  { type: "function", name: "setLiquidityFeeBps", stateMutability: "nonpayable", inputs: [{ name: "newFeeBps", type: "uint256" }], outputs: [] },
  { type: "function", name: "rescueERC20", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "rescueETH", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "event", name: "FeesAccrued", inputs: [{ name: "token", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "FeesClaimed", inputs: [{ name: "token", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }, { name: "caller", type: "address", indexed: true }], anonymous: false },
] as const;

export const launchTokenAbi = [
  { type: "function", name: "getTokenInfo", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "tuple", components: [{ name: "deployer", type: "address" }, { name: "logo", type: "string" }, { name: "description", type: "string" }, { name: "socials", type: "tuple", components: [{ name: "telegram", type: "string" }, { name: "twitter", type: "string" }, { name: "discord", type: "string" }, { name: "website", type: "string" }, { name: "farcaster", type: "string" }] }] }] },
] as const;

export const launchFactoryAbi = [
  { type: "function", name: "createToken", stateMutability: "payable", inputs: [{ name: "name", type: "string" }, { name: "symbol", type: "string" }, { name: "firstBuyAmount", type: "uint256" }, { name: "firstBuyAmountOutMinimum", type: "uint256" }, 
    { name: "info", type: "tuple", components: [{ name: "deployer", type: "address" }, { name: "logo", type: "string" }, { name: "description", type: "string" }, { name: "socials", type: "tuple", 
    components: [{ name: "telegram", type: "string" }, { name: "twitter", type: "string" }, { name: "discord", type: "string" }, { name: "website", type: "string" }, { name: "farcaster", type: "string" }] }] },
    { name: "creatorFees", type: "bool" }], outputs: [{ name: "token", type: "address" }, { name: "positionId", type: "uint256" }] },
  { type: "function", name: "launchFee", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "minWalletBalance", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "launchCooldown", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "lastLaunchAt", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "tickerTaken", stateMutability: "view", inputs: [{ name: "", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "tickerOwner", stateMutability: "view", inputs: [{ name: "", type: "bytes32" }], outputs: [{ type: "address" }] },
  { type: "function", name: "nextPositionId", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "stakingPoolOf", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "address" }] },
  // Zero for a staking-pool launch. stakingPoolOf stays zero for a creator-fee
  // launch, which is what lets StakingPanel keep deciding "is there staking"
  // off that one read alone.
  { type: "function", name: "creatorFeeVaultOf", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "address" }] },
  // Admin: the two halves of switching a live launch between modes. Separate
  // calls on purpose — minting a target is not the same act as diverting a
  // fee stream into it.
  { type: "function", name: "deployRewardTargetFor", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "pool", type: "address" }, { name: "positionId", type: "uint256" }, { name: "creatorFees", type: "bool" }, { name: "creator", type: "address" }], outputs: [{ name: "rewardTarget", type: "address" }] },
  { type: "function", name: "setPositionRewardTarget", stateMutability: "nonpayable", inputs: [{ name: "positionId", type: "uint256" }, { name: "newTarget", type: "address" }], outputs: [] },
  // Owner passthroughs. A StakingPool and a CreatorFeeVault are both owned by
  // the factory, so these are the only route to their onlyOwner functions —
  // without them those settings are unreachable by anyone at all.
  { type: "function", name: "setCreatorFeeVaultClaimFee", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "newBps", type: "uint16" }], outputs: [] },
  { type: "function", name: "setCreatorFeeVaultPlatformRecipient", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "newRecipient", type: "address" }], outputs: [] },
  { type: "function", name: "setStakingPoolTreasury", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "newTreasury", type: "address" }], outputs: [] },
  { type: "function", name: "rescueFromStakingPool", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "foreignToken", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "feeLocker", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "stakingPoolFactory", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "uniswapFactory", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "positionManager", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "weth", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "swapRouter", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "POOL_FEE", stateMutability: "view", inputs: [], outputs: [{ type: "uint24" }] },
  { type: "function", name: "PROJECT_SUPPLY", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "releaseTicker", stateMutability: "nonpayable", inputs: [{ name: "symbol", type: "string" }], outputs: [] },
  { type: "function", name: "setLaunchCooldown", stateMutability: "nonpayable", inputs: [{ name: "newCooldown", type: "uint256" }], outputs: [] },
  { type: "function", name: "setMinWalletBalance", stateMutability: "nonpayable", inputs: [{ name: "newMin", type: "uint256" }], outputs: [] },
  { type: "function", name: "setLaunchFee", stateMutability: "nonpayable", inputs: [{ name: "newFee", type: "uint256" }], outputs: [] },
  { type: "function", name: "withdrawLaunchFees", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }], outputs: [] },
  { type: "function", name: "setFeeLockerPlatformRecipient", stateMutability: "nonpayable", inputs: [{ name: "newRecipient", type: "address" }], outputs: [] },
  { type: "function", name: "transferFeeLockerOwnership", stateMutability: "nonpayable", inputs: [{ name: "newOwner", type: "address" }], outputs: [] },
  { type: "function", name: "setStakingPoolTreasury", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "newTreasury", type: "address" }], outputs: [] },
  { type: "function", name: "setStakingPoolTokenSplit", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "stakerShareBps", type: "uint16" }, { name: "bonusReserveBps", type: "uint16" }], outputs: [] },
  { type: "function", name: "transferStakingPoolOwnership", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "newOwner", type: "address" }], outputs: [] },
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pendingOwner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "transferOwnership", stateMutability: "nonpayable", inputs: [{ name: "newOwner", type: "address" }], outputs: [] },
  { type: "function", name: "acceptOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "renounceOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "event", name: "TokenLaunched", inputs: [{ name: "positionId", type: "uint256", indexed: true }, { name: "token", type: "address", indexed: true }, { name: "creator", type: "address", indexed: true }, { name: "name", type: "string", indexed: false }, { name: "symbol", type: "string", indexed: false }, { name: "nftTokenId", type: "uint256", indexed: false }, { name: "pool", type: "address", indexed: false }, { name: "stakingPool", type: "address", indexed: false }], anonymous: false },
  { type: "event", name: "TickerReleased", inputs: [{ name: "symbol", type: "string", indexed: false }, { name: "previousOwner", type: "address", indexed: false }], anonymous: false },
  { type: "event", name: "ExcessRefunded", inputs: [{ name: "to", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "error", name: "CooldownActive", inputs: [{ name: "availableAt", type: "uint256" }] },
  { type: "error", name: "InsufficientWalletBalance", inputs: [] },
  { type: "error", name: "TickerTaken", inputs: [] },
  { type: "error", name: "InsufficientLaunchFee", inputs: [] },
  { type: "error", name: "InvalidTicker", inputs: [] },
  { type: "error", name: "InsufficientValue", inputs: [] },
  { type: "error", name: "PoolPriceMismatch", inputs: [] },
  { type: "error", name: "RefundFailed", inputs: [] },
  { type: "error", name: "NoCleanAddressFound", inputs: [] },
  { type: "error", name: "AddressMismatch", inputs: [] },
  { type: "error", name: "ZeroAddress", inputs: [] },
] as const;

export const feeLockerAbi = [
  { type: "function", name: "registerPosition", stateMutability: "nonpayable", inputs: [{ name: "positionId", type: "uint256" }, { name: "nftTokenId", type: "uint256" }, { name: "projectToken", type: "address" }, { name: "weth", type: "address" }, { name: "stakingPool", type: "address" }], outputs: [] },
  { type: "function", name: "collectAndDistribute", stateMutability: "nonpayable", inputs: [{ name: "positionId", type: "uint256" }], outputs: [] },
  { type: "function", name: "setStakingPool", stateMutability: "nonpayable", inputs: [{ name: "positionId", type: "uint256" }, { name: "newStakingPool", type: "address" }], outputs: [] },
  { type: "function", name: "setWethDistribution", stateMutability: "nonpayable", inputs: [{ name: "platformBps", type: "uint16" }, { name: "stakingBps", type: "uint16" }], outputs: [] },
  { type: "function", name: "setTokenDistribution", stateMutability: "nonpayable", inputs: [{ name: "burnBps", type: "uint16" }, { name: "stakingBps", type: "uint16" }], outputs: [] },
  { type: "function", name: "setPlatformRecipient", stateMutability: "nonpayable", inputs: [{ name: "newRecipient", type: "address" }], outputs: [] },
  { type: "function", name: "platformRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "wethPlatformBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "wethStakingBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] }, // (inferred)
  { type: "function", name: "tokenBurnBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] }, // (inferred)
  { type: "function", name: "tokenStakingBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] }, // (inferred)
  { type: "function", name: "MAX_PLATFORM_BPS", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] }, // (inferred)
  { type: "function", name: "positionManager", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "positions", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ name: "nftTokenId", type: "uint256" }, { name: "projectToken", type: "address" }, { name: "weth", type: "address" }, { name: "stakingPool", type: "address" }, { name: "exists", type: "bool" }] }, // (partly inferred beyond `.stakingPool`)
  // Output ORDER matters — ABI decoding is positional, and this was wrong
  // until it was checked against the deployed contract. Confirmed live on
  // mainnet position 1: slots decode as 757464e18 burned / 77 burns /
  // 757464e18 to staking / 0.0826 WETH to staking / 0.0826 WETH to platform /
  // 141 claims, which is the order contracts/FeeLocker.sol declares. The
  // previous ordering would have read claimCount as a 1e23 token figure.
  { type: "function", name: "getPositionStats", stateMutability: "view", inputs: [{ name: "positionId", type: "uint256" }], outputs: [{ name: "totalTokenBurned", type: "uint256" }, { name: "burnCount", type: "uint256" }, { name: "totalTokenClaimedToStaking", type: "uint256" }, { name: "totalWethClaimedToStaking", type: "uint256" }, { name: "totalWethClaimedToPlatform", type: "uint256" }, { name: "claimCount", type: "uint256" }] },
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pendingOwner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "transferOwnership", stateMutability: "nonpayable", inputs: [{ name: "newOwner", type: "address" }], outputs: [] },
  { type: "function", name: "acceptOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "renounceOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "event", name: "FeesDistributed", inputs: [{ name: "positionId", type: "uint256", indexed: true }, { name: "tokenBurned", type: "uint256", indexed: false }, { name: "tokenToStaking", type: "uint256", indexed: false }, { name: "wethToStaking", type: "uint256", indexed: false }, { name: "wethToPlatform", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "StakingPoolChanged", inputs: [{ name: "positionId", type: "uint256", indexed: true }, { name: "newStakingPool", type: "address", indexed: false }], anonymous: false },
  { type: "error", name: "ZeroAddress", inputs: [] },
  { type: "error", name: "InvalidBps", inputs: [] },
  { type: "error", name: "PlatformShareTooHigh", inputs: [] },
  { type: "error", name: "PositionNotFound", inputs: [] },
] as const;

export const stakingPoolFactoryAbi = [
  { type: "function", name: "deploy", stateMutability: "nonpayable", inputs: [{ name: "stakingToken", type: "address" }, { name: "weth", type: "address" }, { name: "pool", type: "address" }, { name: "treasury", type: "address" }, { name: "owner_", type: "address" }], outputs: [{ name: "stakingPool", type: "address" }] },
  { type: "event", name: "StakingPoolCreated", inputs: [{ name: "stakingPool", type: "address", indexed: true }, { name: "token", type: "address", indexed: true }], anonymous: false },
] as const;

export const stakingPoolAbi = [
  { type: "function", name: "stakingToken", inputs: [], outputs: [{ name: "", type: "address" }], stateMutability: "view" },
  { type: "function", name: "weth", inputs: [], outputs: [{ name: "", type: "address" }], stateMutability: "view" },
  { type: "function", name: "pool", inputs: [], outputs: [{ name: "", type: "address" }], stateMutability: "view" },
  { type: "function", name: "MAX_BONUS_RESERVE_BPS", inputs: [], outputs: [{ name: "", type: "uint16" }], stateMutability: "view" },
  { type: "function", name: "BONUS_BPS", inputs: [], outputs: [{ name: "", type: "uint16" }], stateMutability: "view" },
  { type: "function", name: "TWAP_WINDOW", inputs: [], outputs: [{ name: "", type: "uint32" }], stateMutability: "view" },
  { type: "function", name: "BONUS_LOCK_DURATION", inputs: [], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "treasury", inputs: [], outputs: [{ name: "", type: "address" }], stateMutability: "view" },
  { type: "function", name: "stakerShareBps", inputs: [], outputs: [{ name: "", type: "uint16" }], stateMutability: "view" },
  { type: "function", name: "bonusReserveBps", inputs: [], outputs: [{ name: "", type: "uint16" }], stateMutability: "view" },
  { type: "function", name: "isFeeder", inputs: [{ name: "", type: "address" }], outputs: [{ name: "", type: "bool" }], stateMutability: "view" },
  { type: "function", name: "feeLocker", inputs: [], outputs: [{ name: "", type: "address" }], stateMutability: "view" },
  { type: "function", name: "feeLockerPositionId", inputs: [], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "wethPerTokenStored", inputs: [], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "tokenPerTokenStored", inputs: [], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "totalStaked", inputs: [], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "bonusReserve", inputs: [], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "userInfo", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "staked", type: "uint256" }, { name: "wethPerTokenPaid", type: "uint256" }, { name: "tokenPerTokenPaid", type: "uint256" }, { name: "pendingWeth", type: "uint256" }, { name: "pendingToken", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "locks", inputs: [{ name: "account", type: "address" }, { name: "index", type: "uint256" }], outputs: [{ name: "amount", type: "uint128" }, { name: "unlockAt", type: "uint64" }], stateMutability: "view" },
  { type: "function", name: "lockHead", inputs: [{ name: "", type: "address" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "totalLocked", inputs: [{ name: "", type: "address" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "getLocks", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "tuple[]", components: [{ name: "amount", type: "uint128" }, { name: "unlockAt", type: "uint64" }] }], stateMutability: "view" },
  { type: "function", name: "owner", inputs: [], outputs: [{ name: "", type: "address" }], stateMutability: "view" },
  { type: "function", name: "pendingOwner", inputs: [], outputs: [{ name: "", type: "address" }], stateMutability: "view" },
  { type: "function", name: "transferOwnership", inputs: [{ name: "newOwner", type: "address" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "acceptOwnership", inputs: [], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "renounceOwnership", inputs: [], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "initialize", inputs: [{ name: "_feeLocker", type: "address" }, { name: "_positionId", type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "setTreasury", inputs: [{ name: "_treasury", type: "address" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "setFeeder", inputs: [{ name: "feeder", type: "address" }, { name: "allowed", type: "bool" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "setTokenSplit", inputs: [{ name: "_stakerShareBps", type: "uint16" }, { name: "_bonusReserveBps", type: "uint16" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "rescueForeignToken", inputs: [{ name: "token", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "notifyReward", inputs: [{ name: "wethAmount", type: "uint256" }, { name: "tokenAmount", type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "stake", inputs: [{ name: "amount", type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "unstake", inputs: [{ name: "amount", type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "claim", inputs: [], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "convertToBonus", inputs: [{ name: "wethAmount", type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
  { type: "function", name: "pendingRewards", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "wethAmt", type: "uint256" }, { name: "tokenAmt", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "freeBalance", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "quoteBonusTokens", inputs: [{ name: "wethAmount", type: "uint256" }], outputs: [{ name: "", type: "uint256" }], stateMutability: "view" },
  { type: "event", name: "Initialized", inputs: [{ name: "feeLocker", type: "address", indexed: false }, { name: "positionId", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "Staked", inputs: [{ name: "user", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "Unstaked", inputs: [{ name: "user", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "RewardNotified", inputs: [{ name: "wethAmount", type: "uint256", indexed: false }, { name: "tokenToRewards", type: "uint256", indexed: false }, { name: "tokenToBonusReserve", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "RewardSentToTreasury", inputs: [{ name: "wethAmount", type: "uint256", indexed: false }, { name: "tokenAmount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "Claimed", inputs: [{ name: "user", type: "address", indexed: true }, { name: "wethAmount", type: "uint256", indexed: false }, { name: "tokenAmount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "BonusConverted", inputs: [{ name: "user", type: "address", indexed: true }, { name: "wethConverted", type: "uint256", indexed: false }, { name: "tokensOut", type: "uint256", indexed: false }, { name: "unlockAt", type: "uint64", indexed: false }], anonymous: false },
  { type: "event", name: "TreasuryUpdated", inputs: [{ name: "newTreasury", type: "address", indexed: true }], anonymous: false },
  { type: "event", name: "FeederUpdated", inputs: [{ name: "feeder", type: "address", indexed: true }, { name: "allowed", type: "bool", indexed: false }], anonymous: false },
  { type: "event", name: "TokenSplitUpdated", inputs: [{ name: "stakerShareBps", type: "uint16", indexed: false }, { name: "bonusReserveBps", type: "uint16", indexed: false }], anonymous: false },
  { type: "event", name: "OwnershipTransferStarted", inputs: [{ name: "previousOwner", type: "address", indexed: true }, { name: "newOwner", type: "address", indexed: true }], anonymous: false },
  { type: "event", name: "OwnershipTransferred", inputs: [{ name: "previousOwner", type: "address", indexed: true }, { name: "newOwner", type: "address", indexed: true }], anonymous: false },
  { type: "error", name: "ZeroAmount", inputs: [] },
  { type: "error", name: "ZeroAddress", inputs: [] },
  { type: "error", name: "InsufficientBalance", inputs: [] },
  { type: "error", name: "BonusReserveInsufficient", inputs: [] },
  { type: "error", name: "NothingToClaim", inputs: [] },
  { type: "error", name: "NotFeeder", inputs: [] },
  { type: "error", name: "AmountTooLarge", inputs: [] },
  { type: "error", name: "AlreadyInitialized", inputs: [] },
  { type: "error", name: "InvalidBps", inputs: [] },
  { type: "error", name: "BonusShareTooHigh", inputs: [] },
] as const;

// LaunchNFT.sol — one EIP-1167 clone per collection (Phase 2, NFT launchpad).
export const launchNFTAbi = [
  { type: "function", name: "mint", stateMutability: "payable", inputs: [{ name: "quantity", type: "uint256" }], outputs: [] },
  { type: "function", name: "tokenURI", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "string" }] },
  { type: "function", name: "getCollectionInfo", stateMutability: "view", inputs: [], outputs: [{ type: "tuple", components: [{ name: "deployer", type: "address" }, { name: "baseURI", type: "string" }, { name: "coverImage", type: "string" }, { name: "description", type: "string" }, { name: "royaltyBps", type: "uint96" }] }] },
  { type: "function", name: "royaltyInfo", stateMutability: "view", inputs: [{ name: "", type: "uint256" }, { name: "salePrice", type: "uint256" }], outputs: [{ name: "receiver", type: "address" }, { name: "amount", type: "uint256" }] },
  { type: "function", name: "deployer", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "factory", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "maxSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "mintPrice", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "maxPerWallet", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalMinted", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "mintedBy", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  // Mint mode: 0 = Ordered, 1 = Random, 2 = Premint (see MINT_MODES below).
  { type: "function", name: "mintMode", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  // Premint mode only, creator-only, free — call repeatedly in batches until
  // totalMinted reaches maxSupply (a large supply won't fit one tx's gas).
  { type: "function", name: "premint", stateMutability: "nonpayable", inputs: [{ name: "quantity", type: "uint256" }], outputs: [] },
  // Creator-only metadata controls — delayed reveal / wrong-CID recovery,
  // then a one-way lock. See contracts/LaunchNFT.sol.
  { type: "function", name: "setBaseURI", stateMutability: "nonpayable", inputs: [{ name: "newBaseURI", type: "string" }], outputs: [] },
  { type: "function", name: "freezeMetadata", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "metadataFrozen", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "event", name: "BaseURIUpdated", inputs: [{ name: "newBaseURI", type: "string", indexed: false }], anonymous: false },
  { type: "event", name: "MetadataFrozen", inputs: [], anonymous: false },
  { type: "error", name: "NotDeployer", inputs: [] },
  { type: "error", name: "MetadataIsFrozen", inputs: [] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "tokenId", type: "uint256" }], outputs: [] },
  { type: "function", name: "getApproved", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "isApprovedForAll", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "operator", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "setApprovalForAll", stateMutability: "nonpayable", inputs: [{ name: "operator", type: "address" }, { name: "approved", type: "bool" }], outputs: [] },
  { type: "event", name: "Minted", inputs: [{ name: "to", type: "address", indexed: true }, { name: "tokenId", type: "uint256", indexed: true }, { name: "pricePaid", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "Transfer", inputs: [{ name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "tokenId", type: "uint256", indexed: true }], anonymous: false },
  { type: "error", name: "SoldOut", inputs: [] },
  { type: "error", name: "WalletCapReached", inputs: [] },
  { type: "error", name: "IncorrectPayment", inputs: [] },
  { type: "error", name: "ZeroQuantity", inputs: [] },
  { type: "error", name: "MintNotPublic", inputs: [] },
  { type: "error", name: "PremintOnly", inputs: [] },
] as const;

/// LaunchNFT.MintMode — keep the numbering in lockstep with the enum in
/// contracts/LaunchNFT.sol; the contract stores the raw uint8.
export const MINT_MODES = [
  {
    value: 0,
    key: "ordered",
    label: "Ordered minting",
    blurb: "Token ids are handed out 0, 1, 2… in mint order. Simplest, fully predictable.",
  },
  {
    value: 1,
    key: "random",
    label: "Random minting",
    blurb: "Each mint draws an unclaimed id at random, so buyers can't cherry-pick rare ids by timing.",
  },
  {
    value: 2,
    key: "premint",
    label: "Premint (no mint page)",
    blurb: "You mint the whole supply to your own wallet up front and sell it on the marketplace. No public mint.",
  },
] as const;

export type MintModeValue = (typeof MINT_MODES)[number]["value"];

export const launchNFTFactoryAbi = [
  { type: "function", name: "createCollection", stateMutability: "payable", inputs: [{ name: "name", type: "string" }, { name: "symbol", type: "string" }, { name: "maxSupply", type: "uint256" }, { name: "mintPrice", type: "uint256" }, { name: "maxPerWallet", type: "uint256" },
    { name: "info", type: "tuple", components: [{ name: "deployer", type: "address" }, { name: "baseURI", type: "string" }, { name: "coverImage", type: "string" }, { name: "description", type: "string" }, { name: "royaltyBps", type: "uint96" }] },
    { name: "mintMode", type: "uint8" }], outputs: [{ name: "collection", type: "address" }] },
  { type: "function", name: "predictCollectionAddress", stateMutability: "view", inputs: [{ name: "creator", type: "address" }, { name: "name", type: "string" }, { name: "symbol", type: "string" }], outputs: [{ type: "address" }] },
  { type: "function", name: "collectionCreationFee", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "launchCooldown", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "minWalletBalance", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "lastLaunchAt", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "platformMintFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "MAX_ROYALTY_BPS", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "nftImplementation", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "platformRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "event", name: "CollectionLaunched", inputs: [{ name: "collection", type: "address", indexed: true }, { name: "creator", type: "address", indexed: true }, { name: "name", type: "string", indexed: false }, { name: "symbol", type: "string", indexed: false }, { name: "maxSupply", type: "uint256", indexed: false }, { name: "mintPrice", type: "uint256", indexed: false }], anonymous: false },
  { type: "error", name: "InsufficientValue", inputs: [] },
  { type: "error", name: "RoyaltyTooHigh", inputs: [] },
  { type: "error", name: "CooldownActive", inputs: [{ name: "availableAt", type: "uint256" }] },
  { type: "error", name: "InsufficientWalletBalance", inputs: [] },
  { type: "event", name: "CollectionMintMode", inputs: [{ name: "collection", type: "address", indexed: true }, { name: "mintMode", type: "uint8", indexed: false }], anonymous: false },
  { type: "error", name: "NameTaken", inputs: [] },
] as const;

export const nftMarketplaceAbi = [
  { type: "function", name: "list", stateMutability: "nonpayable", inputs: [{ name: "nftContract", type: "address" }, { name: "tokenId", type: "uint256" }, { name: "price", type: "uint256" }], outputs: [{ name: "listingId", type: "uint256" }] },
  { type: "function", name: "cancelListing", stateMutability: "nonpayable", inputs: [{ name: "listingId", type: "uint256" }], outputs: [] },
  { type: "function", name: "buy", stateMutability: "payable", inputs: [{ name: "listingId", type: "uint256" }], outputs: [] },
  { type: "function", name: "makeOffer", stateMutability: "payable", inputs: [{ name: "nftContract", type: "address" }, { name: "tokenId", type: "uint256" }, { name: "expiresAt", type: "uint256" }], outputs: [{ name: "offerId", type: "uint256" }] },
  { type: "function", name: "cancelOffer", stateMutability: "nonpayable", inputs: [{ name: "offerId", type: "uint256" }], outputs: [] },
  { type: "function", name: "acceptOffer", stateMutability: "nonpayable", inputs: [{ name: "offerId", type: "uint256" }], outputs: [] },
  { type: "function", name: "listings", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ name: "seller", type: "address" }, { name: "nftContract", type: "address" }, { name: "tokenId", type: "uint256" }, { name: "price", type: "uint256" }, { name: "active", type: "bool" }] },
  { type: "function", name: "offers", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ name: "buyer", type: "address" }, { name: "nftContract", type: "address" }, { name: "tokenId", type: "uint256" }, { name: "amount", type: "uint256" }, { name: "expiresAt", type: "uint256" }] },
  { type: "function", name: "activeListingOf", stateMutability: "view", inputs: [{ name: "", type: "bytes32" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "platformFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "event", name: "Listed", inputs: [{ name: "listingId", type: "uint256", indexed: true }, { name: "nftContract", type: "address", indexed: true }, { name: "tokenId", type: "uint256", indexed: true }, { name: "seller", type: "address", indexed: false }, { name: "price", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "ListingCancelled", inputs: [{ name: "listingId", type: "uint256", indexed: true }], anonymous: false },
  { type: "event", name: "Sold", inputs: [{ name: "listingId", type: "uint256", indexed: true }, { name: "buyer", type: "address", indexed: true }, { name: "price", type: "uint256", indexed: false }, { name: "royaltyPaid", type: "uint256", indexed: false }, { name: "platformFeePaid", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "OfferMade", inputs: [{ name: "offerId", type: "uint256", indexed: true }, { name: "nftContract", type: "address", indexed: true }, { name: "tokenId", type: "uint256", indexed: true }, { name: "buyer", type: "address", indexed: false }, { name: "amount", type: "uint256", indexed: false }, { name: "expiresAt", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "OfferCancelled", inputs: [{ name: "offerId", type: "uint256", indexed: true }], anonymous: false },
  { type: "event", name: "OfferAccepted", inputs: [{ name: "offerId", type: "uint256", indexed: true }, { name: "seller", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "error", name: "NotOwner", inputs: [] },
  { type: "error", name: "NotApproved", inputs: [] },
  { type: "error", name: "AlreadyListed", inputs: [] },
  { type: "error", name: "ListingNotActive", inputs: [] },
  { type: "error", name: "IncorrectPayment", inputs: [] },
  { type: "error", name: "OfferExpired", inputs: [] },
  { type: "error", name: "NotSeller", inputs: [] },
  { type: "error", name: "NotBuyer", inputs: [] },
] as const;

// --- NFT reward distribution (contracts/NFTRevenueDistributor.sol) ---
// One shared contract for every collection — anyone can deposit a reward
// round (native ETH via paymentToken=zeroAddress, or any ERC-20) for a
// collection's holders, split equally across every minted tokenId, each
// claimable exactly once by whoever holds that tokenId when they call
// claim(). See the contract's own doc comment for why unclaimed shares
// travel with the NFT rather than being pinned to whoever held it at
// distribution-creation time.
export const nftRevenueDistributorAbi = [
  { type: "function", name: "createDistribution", stateMutability: "payable", inputs: [{ name: "collection", type: "address" }, { name: "paymentToken", type: "address" }, { name: "amount", type: "uint256" }, { name: "description", type: "string" }], outputs: [{ name: "distributionId", type: "uint256" }] },
  { type: "function", name: "claim", stateMutability: "nonpayable", inputs: [{ name: "distributionId", type: "uint256" }, { name: "tokenId", type: "uint256" }], outputs: [] },
  { type: "function", name: "batchClaim", stateMutability: "nonpayable", inputs: [{ name: "distributionId", type: "uint256" }, { name: "tokenIds", type: "uint256[]" }], outputs: [] },
  { type: "function", name: "reclaimUnclaimed", stateMutability: "nonpayable", inputs: [{ name: "distributionId", type: "uint256" }], outputs: [] },
  { type: "function", name: "distributions", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ name: "collection", type: "address" }, { name: "paymentToken", type: "address" }, { name: "depositor", type: "address" }, { name: "totalAmount", type: "uint256" }, { name: "totalSupplyAtCreation", type: "uint256" }, { name: "claimedAmount", type: "uint256" }, { name: "createdAt", type: "uint256" }, { name: "expiresAt", type: "uint256" }, { name: "reclaimed", type: "bool" }, { name: "description", type: "string" }] },
  { type: "function", name: "hasClaimed", stateMutability: "view", inputs: [{ name: "", type: "uint256" }, { name: "", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "getDistributionCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getClaimableAmount", stateMutability: "view", inputs: [{ name: "distributionId", type: "uint256" }, { name: "tokenId", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "platformFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "event", name: "DistributionCreated", inputs: [{ name: "distributionId", type: "uint256", indexed: true }, { name: "collection", type: "address", indexed: true }, { name: "paymentToken", type: "address", indexed: true }, { name: "depositor", type: "address", indexed: false }, { name: "amount", type: "uint256", indexed: false }, { name: "totalSupplyAtCreation", type: "uint256", indexed: false }, { name: "description", type: "string", indexed: false }], anonymous: false },
  { type: "event", name: "RewardClaimed", inputs: [{ name: "distributionId", type: "uint256", indexed: true }, { name: "tokenId", type: "uint256", indexed: true }, { name: "claimant", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }, { name: "fee", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "UnclaimedReclaimed", inputs: [{ name: "distributionId", type: "uint256", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "DistributionCancelled", inputs: [{ name: "distributionId", type: "uint256", indexed: true }, { name: "amountReturned", type: "uint256", indexed: false }], anonymous: false },
  { type: "error", name: "DistributionNotFound", inputs: [] },
  { type: "error", name: "AlreadyClaimed", inputs: [] },
  { type: "error", name: "DistributionExpired", inputs: [] },
  { type: "error", name: "DistributionNotExpired", inputs: [] },
  { type: "error", name: "AlreadyReclaimed", inputs: [] },
  { type: "error", name: "ZeroAmount", inputs: [] },
  { type: "error", name: "ZeroAddress", inputs: [] },
  { type: "error", name: "ZeroSupply", inputs: [] },
  { type: "error", name: "NotTokenOwner", inputs: [] },
  { type: "error", name: "NotDepositor", inputs: [] },
  { type: "error", name: "FeeTooHigh", inputs: [] },
  { type: "error", name: "IncorrectPayment", inputs: [] },
] as const;

// --- Token Locker (lock.ignition-x.com) ---
// One fixed contract per chain, never redeployed per lock — see
// contracts/TokenLocker.sol. `lock`'s `stakingPool` arg is optional
// (address(0) = plain hold, no yield); when supplied it's verified
// on-chain against `token`, not trusted blindly.
export const tokenLockerAbi = [
  { type: "function", name: "lock", stateMutability: "payable", inputs: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }, { name: "unlockTime", type: "uint256" }, { name: "stakingPool", type: "address" }], outputs: [{ name: "lockId", type: "uint256" }] },
  { type: "function", name: "unlock", stateMutability: "nonpayable", inputs: [{ name: "lockId", type: "uint256" }], outputs: [] },
  // Mid-lock reward withdrawal — principal stays locked and staked, 10% of
  // the rewards taken exactly as at unlock. See contracts/TokenLocker.sol.
  { type: "function", name: "claimRewards", stateMutability: "nonpayable", inputs: [{ name: "lockId", type: "uint256" }], outputs: [] },
  { type: "function", name: "previewUnlock", stateMutability: "view", inputs: [{ name: "lockId", type: "uint256" }], outputs: [{ name: "wethNet", type: "uint256" }, { name: "tokenNet", type: "uint256" }, { name: "wethFee", type: "uint256" }, { name: "tokenFee", type: "uint256" }] },
  { type: "function", name: "locks", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ name: "token", type: "address" }, { name: "owner", type: "address" }, { name: "amount", type: "uint256" }, { name: "unlockTime", type: "uint256" }, { name: "wethPerTokenPaid", type: "uint256" }, { name: "tokenPerTokenPaid", type: "uint256" }, { name: "withdrawn", type: "bool" }] },
  { type: "function", name: "getLockCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "FEE_BPS", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "LOCK_FEE", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  // Vesting schedules — N equal tranches maturing `interval` apart, created
  // in one tx for one flat LOCK_FEE. Each tranche is an ordinary lock
  // underneath, unlocked individually via unlock() as it matures.
  { type: "function", name: "lockVesting", stateMutability: "payable", inputs: [{ name: "token", type: "address" }, { name: "totalAmount", type: "uint256" }, { name: "firstUnlockTime", type: "uint256" }, { name: "interval", type: "uint256" }, { name: "tranches", type: "uint256" }, { name: "stakingPool", type: "address" }], outputs: [{ name: "scheduleId", type: "uint256" }] },
  { type: "function", name: "getScheduleLockIds", stateMutability: "view", inputs: [{ name: "scheduleId", type: "uint256" }], outputs: [{ type: "uint256[]" }] },
  { type: "function", name: "getScheduleSummary", stateMutability: "view", inputs: [{ name: "scheduleId", type: "uint256" }], outputs: [{ name: "token", type: "address" }, { name: "owner", type: "address" }, { name: "totalAmount", type: "uint256" }, { name: "withdrawnAmount", type: "uint256" }, { name: "tranches", type: "uint256" }, { name: "nextUnlockTime", type: "uint256" }] },
  { type: "function", name: "lockScheduleId", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "MAX_TRANCHES", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "event", name: "RewardsClaimed", inputs: [{ name: "lockId", type: "uint256", indexed: true }, { name: "wethReward", type: "uint256", indexed: false }, { name: "tokenReward", type: "uint256", indexed: false }, { name: "wethFee", type: "uint256", indexed: false }, { name: "tokenFee", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "VestingScheduleCreated", inputs: [{ name: "scheduleId", type: "uint256", indexed: true }, { name: "token", type: "address", indexed: true }, { name: "owner", type: "address", indexed: true }, { name: "totalAmount", type: "uint256", indexed: false }, { name: "tranches", type: "uint256", indexed: false }, { name: "firstUnlockTime", type: "uint256", indexed: false }, { name: "interval", type: "uint256", indexed: false }], anonymous: false },
  { type: "error", name: "InvalidTrancheCount", inputs: [] },
  { type: "error", name: "ZeroInterval", inputs: [] },
  { type: "error", name: "AmountTooSmall", inputs: [] },
  { type: "error", name: "ZeroAmount", inputs: [] },
  { type: "error", name: "ZeroAddress", inputs: [] },
  { type: "error", name: "UnlockInPast", inputs: [] },
  { type: "error", name: "StakingPoolTokenMismatch", inputs: [] },
  { type: "error", name: "NotLockOwner", inputs: [] },
  { type: "error", name: "StillLocked", inputs: [] },
  { type: "error", name: "AlreadyWithdrawn", inputs: [] },
  { type: "error", name: "LockNotFound", inputs: [] },
  { type: "error", name: "IncorrectLockFee", inputs: [] },
  { type: "error", name: "FeeTransferFailed", inputs: [] },
  { type: "error", name: "ScheduleNotFound", inputs: [] },
  { type: "error", name: "NothingToClaim", inputs: [] },
  // Owner surface — Ownable2Step, same convention as feeLockerAbi/etc above.
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pendingOwner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "transferOwnership", stateMutability: "nonpayable", inputs: [{ name: "newOwner", type: "address" }], outputs: [] },
  { type: "function", name: "acceptOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "renounceOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "feeRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "setFeeRecipient", stateMutability: "nonpayable", inputs: [{ name: "_feeRecipient", type: "address" }], outputs: [] },
  // LP position NFTs (e.g. Uniswap V3) — plain hold + fee collection, no
  // StakingPool involvement. See contracts/TokenLocker.sol.
  { type: "function", name: "lockNFT", stateMutability: "payable", inputs: [{ name: "positionManager", type: "address" }, { name: "tokenId", type: "uint256" }, { name: "unlockTime", type: "uint256" }], outputs: [{ name: "nftLockId", type: "uint256" }] },
  { type: "function", name: "unlockNFT", stateMutability: "nonpayable", inputs: [{ name: "nftLockId", type: "uint256" }], outputs: [] },
  { type: "function", name: "collectNFTFees", stateMutability: "nonpayable", inputs: [{ name: "nftLockId", type: "uint256" }, { name: "recipient", type: "address" }], outputs: [{ name: "amount0", type: "uint256" }, { name: "amount1", type: "uint256" }] },
  { type: "function", name: "nftLocks", stateMutability: "view", inputs: [{ name: "", type: "uint256" }], outputs: [{ name: "positionManager", type: "address" }, { name: "tokenId", type: "uint256" }, { name: "owner", type: "address" }, { name: "unlockTime", type: "uint256" }, { name: "withdrawn", type: "bool" }] },
  { type: "function", name: "getNFTLockCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "event", name: "Locked", inputs: [{ name: "lockId", type: "uint256", indexed: true }, { name: "token", type: "address", indexed: true }, { name: "owner", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }, { name: "unlockTime", type: "uint256", indexed: false }, { name: "stakingPool", type: "address", indexed: false }], anonymous: false },
  { type: "event", name: "Unlocked", inputs: [{ name: "lockId", type: "uint256", indexed: true }, { name: "principal", type: "uint256", indexed: false }, { name: "wethReward", type: "uint256", indexed: false }, { name: "tokenReward", type: "uint256", indexed: false }, { name: "wethFee", type: "uint256", indexed: false }, { name: "tokenFee", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "NFTLocked", inputs: [{ name: "nftLockId", type: "uint256", indexed: true }, { name: "positionManager", type: "address", indexed: true }, { name: "tokenId", type: "uint256", indexed: true }, { name: "owner", type: "address", indexed: false }, { name: "unlockTime", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "NFTUnlocked", inputs: [{ name: "nftLockId", type: "uint256", indexed: true }], anonymous: false },
  { type: "event", name: "NFTFeesCollected", inputs: [{ name: "nftLockId", type: "uint256", indexed: true }, { name: "recipient", type: "address", indexed: true }, { name: "amount0", type: "uint256", indexed: false }, { name: "amount1", type: "uint256", indexed: false }], anonymous: false },
  { type: "error", name: "ZeroAmount", inputs: [] },
  { type: "error", name: "ZeroAddress", inputs: [] },
  { type: "error", name: "UnlockInPast", inputs: [] },
  { type: "error", name: "StakingPoolTokenMismatch", inputs: [] },
  { type: "error", name: "NotLockOwner", inputs: [] },
  { type: "error", name: "StillLocked", inputs: [] },
  { type: "error", name: "AlreadyWithdrawn", inputs: [] },
  { type: "error", name: "LockNotFound", inputs: [] },
  { type: "error", name: "IncorrectLockFee", inputs: [] },
  { type: "error", name: "FeeTransferFailed", inputs: [] },
] as const;

// --- Music RWA (Phase 3.8) ---
// MusicCampaignFactory.sol — deploys the token/sale/distributor trio for one
// campaign; the binding artist-commitment signature is verified inside
// createCampaign itself, so no separate ABI entry is needed for that check.
export const musicCampaignFactoryAbi = [
  {
    type: "function", name: "createCampaign", stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "string" },
      { name: "symbol", type: "string" },
      { name: "totalSupply", type: "uint256" },
      { name: "fundingGoal", type: "uint256" },
      { name: "durationDays", type: "uint256" },
      { name: "revenueShareBps", type: "uint16" },
      { name: "agreementDocHash", type: "bytes32" },
      { name: "commitmentTimestamp", type: "uint256" },
      { name: "agreementSignature", type: "bytes" },
    ],
    outputs: [{ name: "token", type: "address" }, { name: "sale", type: "address" }, { name: "distributor", type: "address" }],
  },
  { type: "function", name: "getCampaignCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "minFundingGoal", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "minDurationDays", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "maxDurationDays", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "platformSaleFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  {
    type: "event", name: "CampaignCreated",
    inputs: [
      { name: "campaign", type: "address", indexed: true },
      { name: "artist", type: "address", indexed: true },
      { name: "token", type: "address", indexed: false },
      { name: "sale", type: "address", indexed: false },
      { name: "distributor", type: "address", indexed: false },
      { name: "name", type: "string", indexed: false },
      { name: "revenueShareBps", type: "uint16", indexed: false },
      { name: "agreementDocHash", type: "bytes32", indexed: false },
    ],
    anonymous: false,
  },
] as const;

// MusicRevenueSale.sol — one per campaign, KYC-gated USDG-for-token sale.
export const musicRevenueSaleAbi = [
  {
    type: "function", name: "invest", stateMutability: "nonpayable",
    inputs: [
      { name: "amountUsdg", type: "uint256" },
      { name: "level", type: "uint8" },
      { name: "countryCode", type: "uint16" },
      { name: "expiry", type: "uint256" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
  },
  { type: "function", name: "closeSale", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "claimTokens", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "claimRefund", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "withdrawArtistProceeds", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "state", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "totalRaised", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "fundingGoal", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalSupplyForSale", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deadline", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "platformFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "artist", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "contributions", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "hasClaimedTokens", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "artistWithdrawn", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "event", name: "Invested", inputs: [{ name: "investor", type: "address", indexed: true }, { name: "amountUsdg", type: "uint256", indexed: false }, { name: "tokenAllocation", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "SaleClosed", inputs: [{ name: "result", type: "uint8", indexed: false }, { name: "totalRaised", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "TokensClaimed", inputs: [{ name: "investor", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "RefundClaimed", inputs: [{ name: "investor", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "ArtistProceedsWithdrawn", inputs: [{ name: "amount", type: "uint256", indexed: false }], anonymous: false },
] as const;

// RevenueShareToken.sol — the campaign's KYC-gated ERC20; only the reads the
// frontend actually needs beyond the generic erc20Abi above (which already
// covers approve/allowance/balanceOf/decimals for USDG elsewhere).
export const revenueShareTokenAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

// DividendDistributor.sol — one per campaign's RevenueShareToken.
export const dividendDistributorAbi = [
  {
    type: "function", name: "createDistributionWithSnapshot", stateMutability: "nonpayable",
    inputs: [{ name: "paymentToken", type: "address" }, { name: "amount", type: "uint256" }, { name: "description", type: "string" }],
    outputs: [{ name: "distributionId", type: "uint256" }, { name: "snapshotId", type: "uint256" }],
  },
  { type: "function", name: "claimDividend", stateMutability: "nonpayable", inputs: [{ name: "distributionId", type: "uint256" }], outputs: [] },
  { type: "function", name: "batchClaimDividends", stateMutability: "nonpayable", inputs: [{ name: "distributionIds", type: "uint256[]" }], outputs: [] },
  { type: "function", name: "getClaimableAmount", stateMutability: "view", inputs: [{ name: "distributionId", type: "uint256" }, { name: "investor", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getDistributionCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    type: "function", name: "distributions", stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
      { name: "snapshotId", type: "uint256" }, { name: "snapshotBlock", type: "uint256" },
      { name: "paymentToken", type: "address" }, { name: "totalAmount", type: "uint256" },
      { name: "claimedAmount", type: "uint256" }, { name: "createdAt", type: "uint256" },
      { name: "expiresAt", type: "uint256" }, { name: "reclaimed", type: "bool" }, { name: "description", type: "string" },
    ],
  },
  { type: "event", name: "DistributionCreated", inputs: [{ name: "distributionId", type: "uint256", indexed: true }, { name: "paymentToken", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }, { name: "snapshotId", type: "uint256", indexed: false }, { name: "description", type: "string", indexed: false }], anonymous: false },
  { type: "event", name: "DividendClaimed", inputs: [{ name: "distributionId", type: "uint256", indexed: true }, { name: "investor", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }, { name: "fee", type: "uint256", indexed: false }], anonymous: false },
] as const;

// CreatorFeeVault — the alternative reward target to a StakingPool. Only the
// surface the UI needs: what is banked, what a claim would pay, and the claim
// itself. See contracts/CreatorFeeVault.sol.
export const creatorFeeVaultAbi = [
  { type: "function", name: "creator", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "claimFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "platformRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "wethAccrued", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "tokenAccrued", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "wethClaimedLifetime", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "tokenClaimedLifetime", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "claimCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  {
    type: "function",
    name: "previewClaim",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "wethToCreator", type: "uint256" },
      { name: "tokenToCreator", type: "uint256" },
      { name: "wethFee", type: "uint256" },
      { name: "tokenFee", type: "uint256" },
    ],
  },
  { type: "function", name: "claim", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "harvest", stateMutability: "nonpayable", inputs: [], outputs: [] },
  { type: "function", name: "setCreator", stateMutability: "nonpayable", inputs: [{ name: "newCreator", type: "address" }], outputs: [] },
] as const;
