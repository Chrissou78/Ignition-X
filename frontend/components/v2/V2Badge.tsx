import { Zap } from "lucide-react";
import { PairLogo } from "@/components/v2/PairChoice";

// Marks an Ignition X V2 launch (a Uniswap V4 pool) and names the currency it trades against, so a USDG or
// cbBTC pair is never mistaken for an ETH one. Brand blue, as every V2 badge is.
// The same two facts stacked full-width for the narrow column under a card's logo, in the style of the Dex Paid
// and fee-mode tags that sit there.
export function V2StackBadge({ pairSymbol }: { pairSymbol: string }) {
  return (
    <>
      <span
        className="inline-flex items-center justify-center gap-0.5 text-[9.5px] font-bold uppercase tracking-wide border rounded-md px-1 py-[1px] w-full text-ignite border-ignite/45 bg-ignite/[0.08]"
        title={`Ignition X V2 launch on Uniswap V4`}
      >
        <Zap size={9} /> V2
      </span>
      <span
        className="inline-flex items-center justify-center gap-0.5 text-[9.5px] font-bold tracking-wide border rounded-md px-1 py-[1px] w-full text-cream/90 border-line bg-white/[0.04]"
        title={`Trades against ${pairSymbol}`}
      >
        <PairLogo symbol={pairSymbol} size={9} /> {pairSymbol} pair
      </span>
    </>
  );
}

export function V2Badge({ pairSymbol, size = "md" }: { pairSymbol: string; size?: "sm" | "md" }) {
  const pad = size === "sm" ? "px-2 py-0.5 text-[10px]" : "px-2.5 py-1 text-[11px]";
  return (
    <span className="inline-flex items-center gap-1.5" title={`Ignition X V2 launch, trading against ${pairSymbol} on Uniswap V4`}>
      <span className={`inline-flex items-center gap-1 font-bold uppercase tracking-wide text-ignite border border-ignite/45 bg-ignite/[0.08] rounded-full ${pad}`}>
        <Zap size={size === "sm" ? 10 : 11} /> V2
      </span>
      <span className={`inline-flex items-center gap-1 font-bold tracking-wide text-cream/90 border border-line bg-white/[0.04] rounded-full ${pad}`}>
        <PairLogo symbol={pairSymbol} size={size === "sm" ? 11 : 13} /> {pairSymbol} pair
      </span>
    </span>
  );
}

// A creator tax is charged on top of the 1% on every buy and sell, so a launch with one says so wherever it is
// listed: the narrow stacked tag under a card's logo, and the header pill on its page.
const TAX_TONE = "text-down border-down/45 bg-down/[0.08]";
const taxLabel = (bps: number) => `+${bps / 100}%`;

export function TaxStackBadge({ bps }: { bps: number }) {
  if (!(bps > 0)) return null;
  return (
    <span
      className={`inline-flex items-center justify-center gap-0.5 text-[9.5px] font-bold uppercase tracking-wide border rounded-md px-1 py-[1px] w-full ${TAX_TONE}`}
      title={`Creator tax: ${bps / 100}% on every buy and sell, on top of the 1% fee`}
    >
      {taxLabel(bps)} tax
    </span>
  );
}

export function TaxBadge({ bps, size = "md" }: { bps: number; size?: "sm" | "md" }) {
  if (!(bps > 0)) return null;
  const pad = size === "sm" ? "px-2 py-0.5 text-[10px]" : "px-2.5 py-1 text-[11px]";
  return (
    <span
      className={`inline-flex items-center gap-1 font-bold tracking-wide border rounded-full ${pad} ${TAX_TONE}`}
      title={`Creator tax: ${bps / 100}% on every buy and sell, on top of the 1% fee. Fixed at launch.`}
    >
      {taxLabel(bps)} creator tax
    </span>
  );
}

/** How many wallets skipped the snipe tax; links to the list of them and what they hold. */
export function WhitelistBadge({ count, href = "#whitelist" }: { count: number; href?: string }) {
  if (!(count > 0)) return null;
  return (
    <a
      href={href}
      className="inline-flex items-center gap-1 font-bold tracking-wide border rounded-full px-2.5 py-1 text-[11px] text-ignite border-ignite/45 bg-ignite/[0.08] hover:bg-ignite/[0.14] transition-colors"
      title="Wallets the creator whitelisted: they paid no snipe tax in the first seconds. See what they hold."
    >
      {count} whitelisted
    </a>
  );
}
