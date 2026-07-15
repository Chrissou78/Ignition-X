// frontend/lib/uniswapPath.ts
import { encodePacked } from "viem";

export function encodePath(tokens: `0x${string}`[], fees: number[]): `0x${string}` {
  if (tokens.length !== fees.length + 1) throw new Error("tokens/fees length mismatch");
  const types: string[] = [];
  const values: (string | number)[] = [];
  for (let i = 0; i < tokens.length; i++) {
    types.push("address");
    values.push(tokens[i]);
    if (i < fees.length) {
      types.push("uint24");
      values.push(fees[i]);
    }
  }
  return encodePacked(types, values) as `0x${string}`;
}
