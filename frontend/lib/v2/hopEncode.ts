import { encodeAbiParameters, encodePacked, zeroAddress, type Address, type Hex } from "viem";
import { CMD_V4_SWAP, SETTLE_ALL, SWAP_EXACT_IN_SINGLE, TAKE_ALL, type PoolKey } from "./encode";

// A V2 launch traded from or into a token that is not its pair currency, in ONE Universal Router call: a Uniswap
// V3 leg between that token and the pair currency, and the launch's own V4 pool. A buy runs the V3 leg first and
// pays the V4 pool from what it left on the router; a sell takes the V4 output onto the router and runs the V3
// leg from it. The router's ETH/WETH steps bridge an ETH pair (the V4 pool holds native ETH, the V3 pools WETH).
// Only the final output carries the trade's minimum: an intermediate amount has no floor of its own, as in any
// multi-hop swap, since the last check covers the whole route. Command and action ids and argument layouts follow
// UR Commands.sol / Dispatcher.sol and v4-periphery Actions.sol / V4Router.sol.

export const CMD_V3_SWAP_EXACT_IN = 0x00;
export const CMD_PERMIT2_TRANSFER_FROM = 0x02;
export const CMD_SWEEP = 0x04;
export const CMD_WRAP_ETH = 0x0b;
export const CMD_UNWRAP_WETH = 0x0c;
export const SETTLE = 0x0b;
export const TAKE = 0x0e;

/** Router placeholders (ActionConstants): the caller, the router itself, "the router's whole balance", "the open delta". */
export const MSG_SENDER = "0x0000000000000000000000000000000000000001" as Address;
export const ADDRESS_THIS = "0x0000000000000000000000000000000000000002" as Address;
export const CONTRACT_BALANCE = 1n << 255n;
export const OPEN_DELTA = 0n;

export interface HopPlanInput {
  side: "buy" | "sell";
  key: PoolKey;
  /** The launch token. */
  token: Address;
  /** The V4 pool's other currency: the zero address for native ETH. */
  pairCurrency: Address;
  weth: Address;
  /** The token the user pays (buy) or receives (sell), other than the launch; native ETH as `isNative`. */
  other: { address: Address; isNative: boolean };
  /** The V3 path between `other` (WETH for native ETH) and the pair currency (WETH for an ETH pair), in the trade's
   *  direction; null when they are the same token and no V3 swap is needed (WETH against an ETH pair). */
  v3Path: Hex | null;
  amountIn: bigint;
  minOut: bigint;
}

export interface HopPlan {
  commands: Hex;
  inputs: Hex[];
  /** ETH sent with the call: the amount in when the user pays native ETH, else 0. */
  value: bigint;
  /** The token the router pulls from the user through Permit2, or null when the user pays native ETH. */
  pullToken: Address | null;
}

const SWAP_PARAMS = [
  {
    type: "tuple",
    components: [
      {
        name: "poolKey",
        type: "tuple",
        components: [
          { name: "currency0", type: "address" },
          { name: "currency1", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "tickSpacing", type: "int24" },
          { name: "hooks", type: "address" },
        ],
      },
      { name: "zeroForOne", type: "bool" },
      { name: "amountIn", type: "uint128" },
      { name: "amountOutMinimum", type: "uint128" },
      // The deployed V4Router's six-field struct (see encode.ts encodeV4SwapExactInSingle).
      { name: "minHopPriceX36", type: "uint256" },
      { name: "hookData", type: "bytes" },
    ],
  },
] as const;

const swapParam = (key: PoolKey, zeroForOne: boolean, amountIn: bigint, minOut: bigint) =>
  encodeAbiParameters(SWAP_PARAMS, [{ poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, minHopPriceX36: 0n, hookData: "0x" }]);
const addrUint = (a: Address, n: bigint) => encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [a, n]);
// The deployed routers' V3_SWAP_EXACT_IN takes a sixth field, `uint256[] minHopPriceX36` (empty: no per-hop price
// check), as their V4 swap struct does. Without it the router reads past the input and reverts SliceOutOfBounds.
const v3In = (recipient: Address, amountIn: bigint, minOut: bigint, path: Hex, payerIsUser: boolean) =>
  encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }, { type: "bool" }, { type: "uint256[]" }],
    [recipient, amountIn, minOut, path, payerIsUser, []],
  );
const v4 = (actions: number[], params: Hex[]) =>
  encodeAbiParameters(
    [{ type: "bytes" }, { type: "bytes[]" }],
    [encodePacked(actions.map(() => "uint8"), actions), params],
  );

export function planV4Hop(p: HopPlanInput): HopPlan {
  const pairIsEth = p.pairCurrency.toLowerCase() === zeroAddress;
  const zeroForOne = p.key.currency0.toLowerCase() === (p.side === "buy" ? p.pairCurrency : p.token).toLowerCase();
  const cmds: number[] = [];
  const inputs: Hex[] = [];
  const add = (c: number, input: Hex) => {
    cmds.push(c);
    inputs.push(input);
  };

  if (p.side === "buy") {
    // 1. Bring the pair currency onto the router.
    if (p.other.isNative) add(CMD_WRAP_ETH, addrUint(ADDRESS_THIS, p.amountIn));
    if (p.v3Path) {
      add(CMD_V3_SWAP_EXACT_IN, v3In(ADDRESS_THIS, p.amountIn, 0n, p.v3Path, !p.other.isNative));
    } else {
      // WETH against an ETH pair: pull the WETH, then unwrap it below.
      add(CMD_PERMIT2_TRANSFER_FROM, encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint160" }], [p.weth, ADDRESS_THIS, p.amountIn]));
    }
    if (pairIsEth) add(CMD_UNWRAP_WETH, addrUint(ADDRESS_THIS, 0n));
    // 2. Pay the V4 pool with all of it, swap the credit, and send the launch token to the caller.
    add(
      CMD_V4_SWAP,
      v4(
        [SETTLE, SWAP_EXACT_IN_SINGLE, TAKE_ALL],
        [
          encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bool" }], [p.pairCurrency, CONTRACT_BALANCE, false]),
          swapParam(p.key, zeroForOne, OPEN_DELTA, 0n),
          addrUint(p.token, p.minOut),
        ],
      ),
    );
    return {
      commands: encodePacked(cmds.map(() => "uint8"), cmds),
      inputs,
      value: p.other.isNative ? p.amountIn : 0n,
      pullToken: p.other.isNative ? null : p.other.address,
    };
  }

  // Sell. 1. The launch token (pulled through Permit2) into the V4 pool, its output kept on the router.
  add(
    CMD_V4_SWAP,
    v4(
      [SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE],
      [
        swapParam(p.key, zeroForOne, p.amountIn, 0n),
        addrUint(p.token, p.amountIn),
        encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [p.pairCurrency, ADDRESS_THIS, OPEN_DELTA]),
      ],
    ),
  );
  // 2. ETH from an ETH pair becomes WETH for the V3 pools.
  if (pairIsEth) add(CMD_WRAP_ETH, addrUint(ADDRESS_THIS, CONTRACT_BALANCE));
  // 3. On to the token the user asked for, the minimum checked on what reaches them.
  if (!p.v3Path) {
    add(CMD_SWEEP, encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [p.weth, MSG_SENDER, p.minOut]));
  } else if (p.other.isNative) {
    add(CMD_V3_SWAP_EXACT_IN, v3In(ADDRESS_THIS, CONTRACT_BALANCE, 0n, p.v3Path, false));
    add(CMD_UNWRAP_WETH, addrUint(MSG_SENDER, p.minOut));
  } else {
    add(CMD_V3_SWAP_EXACT_IN, v3In(MSG_SENDER, CONTRACT_BALANCE, p.minOut, p.v3Path, false));
  }
  return { commands: encodePacked(cmds.map(() => "uint8"), cmds), inputs, value: 0n, pullToken: p.token };
}
