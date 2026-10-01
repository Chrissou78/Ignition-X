// PROBETS' colours, declared in one place so the bet page and the ops console
// cannot drift apart.
// Steel, like the rest of HoodXchange. PROBETS used to carry its own navy and
// orange identity; the keys keep their old names so every surface follows
// from here, but none of them is blue or orange any more.
//   navy / navyDeep  panel gradient, and the dark text on silver buttons
//   orange           the primary action (solid silver) and the wordmark accent
//   gold             headings, borders and accent text (silver)
//   ink              secondary text (steel)
export const PB = {
  navy: "#181D23",
  navyDeep: "#0E1115",
  orange: "#E3E8EC",
  gold: "#C9D0D6",
  ink: "#8B949C",
} as const;

/** The card background used by every PROBETS surface. */
export const panelStyle = {
  borderColor: `${PB.gold}33`,
  background: `linear-gradient(180deg, ${PB.navy}, ${PB.navyDeep})`,
} as const;

export function fmtUsd(n: number | null | undefined, dp = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `$${n.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
}

/** ETH the way PROBETS shows it: the unit of account, so it is the headline
 *  figure, with dollars beside it only as a conversion. A balance must never
 *  read as zero if it is nonzero, and must never read as more than it is: for
 *  small amounts, decimals widen to show the first significant digits. */
export function fmtEth(n: number | null | undefined, dp = 4): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n === 0) return "0 ETH";
  const need = Math.abs(n) < 1 ? Math.ceil(-Math.log10(Math.abs(n))) + 2 : 0;
  const max = Math.min(9, Math.max(dp, need));
  return `${n.toLocaleString(undefined, { minimumFractionDigits: Math.min(2, max), maximumFractionDigits: max })} ETH`;
}

/** American odds the way a sportsbook prints them: +250, -180. */
export function fmtAmerican(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "—";
  return n > 0 ? `+${Math.round(n)}` : String(Math.round(n));
}

export function fmtPct(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

export function fmtKickoff(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short" })} ${d.toLocaleTimeString(
    undefined,
    { hour: "2-digit", minute: "2-digit" }
  )}`;
}
