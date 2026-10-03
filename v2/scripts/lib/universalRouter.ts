// Encoding a single-pool V4 swap for the Universal Routers deployed on Robinhood Chain. The fork tests and
// the deploy rehearsal both trade through this, so the encoding the site and bots must copy is the one
// that is proven against the live routers.

// Universal Router command and V4Router actions (v4-periphery Actions.sol, UR Commands.sol).
export const CMD_V4_SWAP = 0x10;
export const SWAP_EXACT_IN_SINGLE = 0x06;
export const SETTLE_ALL = 0x0c;
export const TAKE_ALL = 0x0f;

export const POOL_KEY_T = "tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
export const UR_ABI = [
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
  "function poolManager() view returns (address)",
];
export const QUOTER_ABI = [
  `function quoteExactInputSingle(tuple(${POOL_KEY_T} poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)`,
];
export const PERMIT2_ABI = ["function approve(address token, address spender, uint160 amount, uint48 expiration)"];

/// The Universal Router input for one exact-in single-pool V4 swap (brief §7.3): SWAP_EXACT_IN_SINGLE,
/// then SETTLE_ALL of the input (native ETH from the call's value, an ERC-20 pulled from the caller
/// through Permit2), then TAKE_ALL of the output to the caller.
///
/// The deployed routers run a newer V4Router than the npm v4-periphery 1.0.3 this project compiles: its
/// ExactInputSingleParams has a `uint256 minHopPriceX36` (0 = no per-hop price check) between
/// amountOutMinimum and hookData. The 1.0.3 layout is misread rather than refused: the router takes
/// hookData's length from currency0, which is 0 for a native-ETH pool, so an ETH swap encoded the old way
/// happens to go through, while any ERC-20 pair reverts with empty data. The site and bots must encode
/// this six-field struct.
export function v4SwapExactInSingle(ethers: any, key: any, zeroForOne: boolean, amountIn: bigint, minOut: bigint): string {
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const [inC, outC] = zeroForOne ? [key.currency0, key.currency1] : [key.currency1, key.currency0];
  const actions = ethers.solidityPacked(["uint8", "uint8", "uint8"], [SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL]);
  const params = [
    coder.encode(
      [`tuple(${POOL_KEY_T} poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, uint256 minHopPriceX36, bytes hookData)`],
      [{ poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, minHopPriceX36: 0n, hookData: "0x" }],
    ),
    coder.encode(["address", "uint256"], [inC, amountIn]),
    coder.encode(["address", "uint256"], [outC, minOut]),
  ];
  return coder.encode(["bytes", "bytes[]"], [actions, params]);
}

/// `execute` calldata pieces for that swap: the single V4_SWAP command and its input.
export function v4SwapCommand(ethers: any, key: any, zeroForOne: boolean, amountIn: bigint, minOut: bigint) {
  return { commands: ethers.toBeHex(CMD_V4_SWAP, 1), inputs: [v4SwapExactInSingle(ethers, key, zeroForOne, amountIn, minOut)] };
}
