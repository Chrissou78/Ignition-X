// What a token page tells search engines and share cards. Pure: the row comes from lib/seo/tokenSeoFetch.ts. A
// hidden launch, or a V2 launch still inside its stealth window (same half-open rule as lib/v2/stealth.ts), is not
// public and yields null, so nothing about it reaches metadata or the share image.
import { launchFeeMode, type FeeMode } from "../feeModePill";

export interface TokenSeoRow {
  name: string;
  symbol: string;
  token_address: string;
  version: number | null;
  pair_symbol: string | null;
  base_dest: number | null;
  fee_mode: FeeMode | null;
  creator_tax_bps: number | null;
  stealth_until: string | null;
  timestamp: string;
  hidden: boolean;
  description: string | null;
  logo_url: string | null;
}

export interface TokenSeo {
  name: string;
  symbol: string;
  address: string;
  description: string | null;
  logoUrl: string | null;
  pair: string;
  feeMode: FeeMode | null;
  taxBps: number;
  launchedAt: string;
}

function inStealth(row: TokenSeoRow, now: number): boolean {
  if (row.version !== 2 || !row.stealth_until) return false;
  const until = Date.parse(row.stealth_until);
  return Number.isFinite(until) && now < until;
}

export function toTokenSeo(row: TokenSeoRow, now: number): TokenSeo | null {
  if (row.hidden || inStealth(row, now)) return null;
  const version = row.version === 2 ? 2 : 1;
  return {
    name: row.name,
    symbol: row.symbol,
    address: row.token_address,
    description: row.description,
    logoUrl: row.logo_url,
    pair: version === 2 && row.pair_symbol ? row.pair_symbol : "ETH",
    feeMode: launchFeeMode({ version, base_dest: row.base_dest, fee_mode: row.fee_mode }),
    taxBps: row.creator_tax_bps ?? 0,
    launchedAt: row.timestamp,
  };
}

export function tokenTitle(t: TokenSeo): string {
  return `${t.name} ($${t.symbol})`;
}

export function feeModeWords(m: FeeMode | null): string | null {
  if (m === "stakers") return "fees go to stakers";
  if (m === "creator") return "fees go to the creator";
  if (m === "burn") return "fees buy back and burn the token";
  return null;
}

const MAX = 160;

export function tokenDescription(t: TokenSeo, chainLabel: string): string {
  const own = (t.description ?? "").replace(/\s+/g, " ").trim();
  if (own) {
    if (own.length <= MAX) return own;
    const cut = own.slice(0, MAX - 1);
    const at = cut.lastIndexOf(" ");
    return `${(at > 80 ? cut.slice(0, at) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
  }
  const parts = [`Pair ${t.pair}`];
  const fee = feeModeWords(t.feeMode);
  if (fee) parts.push(fee);
  if (t.taxBps > 0) parts.push(`${t.taxBps / 100}% creator tax`);
  parts.push("liquidity locked for good");
  return `Trade $${t.symbol} on ${chainLabel}. ${parts.join(", ")}.`;
}
