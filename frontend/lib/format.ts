import { formatUnits } from "viem";

// Creators often type a bare domain (e.g. "hoodxchange.com") or an on-chain
// logo/banner URL can be missing its protocol — without this, the browser
// resolves it as a path relative to the current page instead of an
// external/CDN URL.
export function withProtocol(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

// Pin the locale so numbers render identically regardless of the visitor's
// OS/browser locale settings (this was the main source of inconsistency).
const LOCALE = "en-US";

export function formatTokenAmount(
  raw: bigint | undefined,
  decimals: number,
  maxFractionDigits = 4
): string {
  if (raw === undefined || raw === 0n) return "0";
  const full = formatUnits(raw, decimals);
  const [wholePart, fracPart = ""] = full.split(".");
  const wholeFormatted = BigInt(wholePart).toLocaleString(LOCALE);
  const truncatedFrac = fracPart.slice(0, maxFractionDigits).replace(/0+$/, "");
  const isDust = wholePart === "0" && !truncatedFrac && raw > 0n;
  if (isDust) return `<0.${"0".repeat(Math.max(maxFractionDigits - 1, 0))}1`;
  return truncatedFrac ? `${wholeFormatted}.${truncatedFrac}` : wholeFormatted;
}

export function formatNumber(n: number, maxFractionDigits = 4): string {
  if (!Number.isFinite(n) || n === 0) return "0";
  const dustFloor = Math.pow(10, -maxFractionDigits);
  if (n > 0 && n < dustFloor) return `<${dustFloor}`;
  // Always respect the caller's requested precision — no silent 2-decimal
  // cap above 1000 anymore, and always the same locale as formatTokenAmount.
  return n.toLocaleString(LOCALE, { maximumFractionDigits: maxFractionDigits });
}

// For controlled <input> fields only: truncates to a sane precision with
// NO comma grouping, since commas would break parseUnits() and typing.
export function formatInputAmount(
  raw: bigint,
  decimals: number,
  maxFractionDigits = 8
): string {
  if (raw === 0n) return "0";
  const full = formatUnits(raw, decimals);
  const [wholePart, fracPart = ""] = full.split(".");
  const truncatedFrac = fracPart.slice(0, maxFractionDigits).replace(/0+$/, "");
  return truncatedFrac ? `${wholePart}.${truncatedFrac}` : wholePart;
}

export function formatUsd(n: number | null | undefined): string | null {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return null;
  if (n === 0) return "$0.00";
  if (n < 0.01) return "<$0.01";
  return n.toLocaleString(LOCALE, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * A USD figure for a PRICE, where formatUsd's two decimals are useless.
 *
 * formatUsd collapses anything under a cent to "<$0.01", which is the right
 * call for a balance and the wrong one for a launchpad token: those trade at
 * a tiny fraction of a cent, so every row would read "<$0.01" and the column
 * would carry no information at all.
 *
 * Four significant figures throughout, so the magnitude is always visible,
 * and exponential below a millionth rather than a run of zeroes nobody can
 * count at a glance.
 */
export function formatUsdPrice(n: number | null | undefined): string | null {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return null;
  if (n === 0) return "$0";
  if (n >= 1) return `$${n.toLocaleString(LOCALE, { maximumFractionDigits: 2 })}`;
  if (n < 1e-6) return `$${n.toExponential(3)}`;
  // toPrecision keeps the leading zeros that matter and drops the trailing
  // ones that do not: 0.00032451 -> "0.0003245", not "0.00032450000".
  return `$${Number(n.toPrecision(4))}`;
}

export function formatCompactNumber(n: number, maxFractionDigits = 4): string {
  if (!Number.isFinite(n)) return "0";
  if (n === 0) return "0";
  if (Math.abs(n) >= 1000) {
    return n.toLocaleString(LOCALE, { notation: "compact", maximumFractionDigits: 2 });
  }
  if (Math.abs(n) >= 1) {
    return n.toLocaleString(LOCALE, { maximumFractionDigits: 4 });
  }
  // Sub-1 prices (very common right after a launch): show enough significant
  // digits to actually distinguish ticks instead of rounding everything to "0".
  const sigDigits = Math.min(Math.max(2, Math.ceil(-Math.log10(Math.abs(n))) + 2), 10);
  return n.toLocaleString(LOCALE, { maximumFractionDigits: Math.min(sigDigits, maxFractionDigits + 6) });
}

export function formatCompactUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) < 1000) return `$${value.toFixed(2)}`;
  return `$${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(value)}`;
}

export function formatTokenPrice(value: number | null, unit = "ETH"): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value === 0) return `0 ${unit}`;
  return Math.abs(value) >= 0.0001
    ? `${value.toFixed(6)} ${unit}`
    : `${value.toExponential(4)} ${unit}`;
}
