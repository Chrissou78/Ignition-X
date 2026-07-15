import { formatUnits } from "viem";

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
  if (truncatedFrac) return `${wholeFormatted}.${truncatedFrac}`;
  const isDust = wholePart === "0" && raw > 0n;
  if (isDust) return `<0.${"0".repeat(maxFractionDigits - 1)}1`;
  return wholeFormatted;
}

export function formatNumber(n: number, maxFractionDigits = 4): string {
  if (!Number.isFinite(n)) return "0";
  if (n === 0) return "0";
  const dustFloor = Math.pow(10, -maxFractionDigits);
  if (n > 0 && n < dustFloor) return `<${dustFloor}`;
  if (n < 1000) return n.toLocaleString(undefined, { maximumFractionDigits: maxFractionDigits });
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}