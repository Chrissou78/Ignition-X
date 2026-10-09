import { encodeAbiParameters, encodePacked, keccak256, toHex, type Address, type Hex } from "viem";

// Encoding a single-pool V4 swap for the Universal Router. This is a line-for-line port of
// v2/scripts/lib/universalRouter.ts, which the fork tests and the deploy rehearsal run against the live
// routers, so the bytes here must stay identical to it (encode.test.mts pins them).

// Universal Router command and V4Router actions (v4-periphery Actions.sol, UR Commands.sol).
export const CMD_V4_SWAP = 0x10;
export const SWAP_EXACT_IN_SINGLE = 0x06;
export const SETTLE_ALL = 0x0c;
export const TAKE_ALL = 0x0f;

export type PoolKey = {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
};

const POOL_KEY_COMPONENTS = [
  { name: "currency0", type: "address" },
  { name: "currency1", type: "address" },
  { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" },
  { name: "hooks", type: "address" },
] as const;

/// A V4 pool id is the keccak256 of the ABI-encoded key (v4-core PoolIdLibrary.toId), which for a static
/// tuple of five words is keccak256 over the 160 bytes.
export function poolIdOf(key: PoolKey): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "tuple", components: POOL_KEY_COMPONENTS }],
      [key],
    ),
  );
}

export type SwapExactInSingleInput = {
  key: PoolKey;
  zeroForOne: boolean;
  amountIn: bigint;
  minOut: bigint;
  hookData?: Hex;
};

/// The Universal Router `execute` pieces for one exact-in single-pool V4 swap: the single V4_SWAP command
/// and its input (SWAP_EXACT_IN_SINGLE, then SETTLE_ALL of the input currency, then TAKE_ALL of the output
/// to the caller). Native ETH is paid from the call's value; an ERC-20 input is pulled through Permit2.
///
/// The deployed routers run a newer V4Router than the npm v4-periphery 1.0.3: its ExactInputSingleParams
/// has a `uint256 minHopPriceX36` (0 means no per-hop price check) between amountOutMinimum and hookData.
/// The old five-field layout is misread rather than refused, and any ERC-20 pair then reverts with empty
/// data, so this must encode the six-field struct.
export function encodeV4SwapExactInSingle({
  key,
  zeroForOne,
  amountIn,
  minOut,
  hookData = "0x",
}: SwapExactInSingleInput): { commands: Hex; inputs: Hex[] } {
  const [inC, outC] = zeroForOne ? [key.currency0, key.currency1] : [key.currency1, key.currency0];
  const actions = encodePacked(["uint8", "uint8", "uint8"], [SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL]);
  const params = [
    encodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { name: "poolKey", type: "tuple", components: POOL_KEY_COMPONENTS },
            { name: "zeroForOne", type: "bool" },
            { name: "amountIn", type: "uint128" },
            { name: "amountOutMinimum", type: "uint128" },
            { name: "minHopPriceX36", type: "uint256" },
            { name: "hookData", type: "bytes" },
          ],
        },
      ],
      [{ poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, minHopPriceX36: 0n, hookData }],
    ),
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [inC, amountIn]),
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [outC, minOut]),
  ];
  return {
    commands: toHex(CMD_V4_SWAP, { size: 1 }),
    inputs: [encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [actions, params])],
  };
}

// Minimal ABI fragments for the periphery contracts V2 trades through; the V2 protocol's own contracts come
// from config/v2.generated.ts. The Quoter is the V4 one (a single struct argument, unlike V1's QuoterV2) and
// its quote is an eth_call that reverts internally, so it is declared nonpayable like V1's quoterAbi.
export const v4QuoterAbi = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "poolKey", type: "tuple", components: POOL_KEY_COMPONENTS },
          { name: "zeroForOne", type: "bool" },
          { name: "exactAmount", type: "uint128" },
          { name: "hookData", type: "bytes" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

export const universalRouterAbi = [
  {
    type: "function",
    name: "execute",
    stateMutability: "payable",
    inputs: [
      { name: "commands", type: "bytes" },
      { name: "inputs", type: "bytes[]" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [],
  },
] as const;
