// frontend/lib/format.ts
import { formatUnits } from "viem";

/**
 * Formats a raw on-chain bigint amount into a human-readable string.
 * - Adds thousands separators to the integer part.
 * - Truncates (does not round) the fractional part to `maxFractionDigits`.
 * - Strips trailing zeros from the fraction.
 * - Shows "<0.0001"-style output for non-zero dust instead of a misleading "0".
 */
export function formatTokenAmount(
  raw: bigint | undefined,
  decimals: number,
  maxFractionDigits = 4
): string {
  if (raw === undefined) return "0";

  const full = formatUnits(raw, decimals);
  const [wholePart, fracPart = ""] = full.split(".");

  const wholeFormatted = BigInt(wholePart).toLocaleString("en-US");

  const truncatedFrac = fracPart.slice(0, maxFractionDigits).replace(/0+$/, "");

  if (truncatedFrac) {
    return `${wholeFormatted}.${truncatedFrac}`;
  }

  // No visible fraction after truncation — check if there's dust we're hiding.
  const isDust = wholePart === "0" && raw > 0n;
  if (isDust) {
    return `<0.${"0".repeat(maxFractionDigits - 1)}1`;
  }

  return wholeFormatted;
}
