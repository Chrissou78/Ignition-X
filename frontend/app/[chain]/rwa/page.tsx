"use client";

// Music RWA campaign browse page — replaces the admin-gated placeholder.
// Mirrors app/[chain]/nft/page.tsx's shape: a search box over a
// useQuery-backed list, cards linking to each campaign's detail page, a
// prominent create button. Funding amounts are stored on-chain (and in the
// indexer) in USDG's raw base units, so this page reads USDG's decimals()
// on-chain rather than assuming 18 — same "read the contract, don't guess"
// rule the rest of the codebase follows for token decimals.
import { useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { Plus } from "lucide-react";
import { useReadContract } from "wagmi";
import { getChainConfig, musicRwaPaymentTokenAddress } from "@/config/chains";
import { erc20Abi } from "@/config/abis";
import { useCampaignsWithStats } from "@/hooks/useCampaignsWithStats";
import { MusicCampaignRow } from "@/lib/musicRwaApi";
import { musicCampaignHref, featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatTokenAmount } from "@/lib/format";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { AdminGate } from "@/components/AdminGate";

const STATE_LABEL: Record<MusicCampaignRow["state"], string> = {
  active: "Active",
  funded: "Funded",
  failed: "Failed",
};
const STATE_CLASS: Record<MusicCampaignRow["state"], string> = {
  active: "text-ignite border-ignite/40 bg-ignite/10",
  funded: "text-gold border-gold/40 bg-gold/10",
  failed: "text-red-400 border-red-400/40 bg-red-400/10",
};

function deadlineLabel(deadline: string, state: MusicCampaignRow["state"]): string {
  if (state !== "active") return "Closed";
  const remainingMs = new Date(deadline).getTime() - Date.now();
  if (remainingMs <= 0) return "Ended";
  const days = Math.floor(remainingMs / 86_400_000);
  const hours = Math.floor((remainingMs % 86_400_000) / 3_600_000);
  if (days > 0) return `${days}d ${hours}h left`;
  const minutes = Math.floor((remainingMs % 3_600_000) / 60_000);
  return `${hours}h ${minutes}m left`;
}

export default function RwaPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const subdomain = useSubdomain();
  const { campaigns, isLoading } = useCampaignsWithStats(chainConfig);
  const [search, setSearch] = useState("");

  const paymentTokenAddress = musicRwaPaymentTokenAddress(chainConfig);
  const { data: usdgDecimalsData } = useReadContract({
    address: paymentTokenAddress,
    abi: erc20Abi,
    functionName: "decimals",
    chainId: chainConfig.chainId,
    query: { enabled: Boolean(paymentTokenAddress) },
  });
  const usdgDecimals = usdgDecimalsData ?? 18;

  const filtered = useMemo(() => {
    if (!search.trim()) return campaigns;
    const q = search.trim().toLowerCase();
    return campaigns.filter(
      (c) => c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q) || c.token_address.toLowerCase() === q
    );
  }, [campaigns, search]);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-6">
        {/* Admin-gated during development — remove once Music RWA is ready for public launch. See components/AdminGate.tsx. */}
        <AdminGate message="Music RWA is admin-only for now, while it's still in dev/test — sign to confirm access.">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Music RWA</div>
              <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Campaigns</h1>
              <p className="text-muted text-sm mt-2 max-w-lg">
                Invest in a share of an artist&rsquo;s future music earnings, or launch your own revenue-share campaign.
              </p>
            </div>
            <Button href={featureHref("rwa", chainConfig.slug, subdomain) + "/create"} variant="green">
              <Plus size={16} /> Launch a campaign
            </Button>
          </div>

          <input
            type="text"
            placeholder="Search name, ticker, or address…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-transparent border border-line rounded-full px-4 py-2 text-sm"
          />

          {!chainConfig.musicCampaignFactoryAddress ? (
            <p className="text-muted text-sm text-center py-12">The Music RWA platform isn&rsquo;t deployed on {chainConfig.name} yet.</p>
          ) : isLoading ? (
            <p className="text-muted text-sm">Loading campaigns…</p>
          ) : filtered.length === 0 ? (
            <p className="text-muted text-sm text-center py-12">
              {search ? "No campaigns match your search." : "No campaigns launched yet — be the first."}
            </p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {filtered.map((c) => (
                <CampaignCard
                  key={c.token_address}
                  campaign={c}
                  usdgDecimals={usdgDecimals}
                  href={musicCampaignHref(chainConfig.slug, c.token_address, subdomain)}
                />
              ))}
            </div>
          )}
        </AdminGate>
      </main>
    </PageChrome>
  );
}

function CampaignCard({ campaign, usdgDecimals, href }: { campaign: MusicCampaignRow; usdgDecimals: number; href: string }) {
  const raised = BigInt(campaign.total_raised);
  const goal = BigInt(campaign.funding_goal);
  const pct = goal > 0n ? Math.min(100, Number((raised * 10000n) / goal) / 100) : 0;

  return (
    <Panel href={href} className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display font-black uppercase text-lg truncate">
            {campaign.name} <span className="text-muted font-mono text-sm">${campaign.symbol}</span>
          </h3>
          <p className="text-xs text-muted mt-0.5">
            by {campaign.artist.slice(0, 6)}…{campaign.artist.slice(-4)}
          </p>
        </div>
        <span className={`text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full border shrink-0 ${STATE_CLASS[campaign.state]}`}>
          {STATE_LABEL[campaign.state]}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div>
          <div className="text-muted">Revenue share</div>
          <div className="font-mono text-text">{(campaign.revenue_share_bps / 100).toFixed(2)}%</div>
        </div>
        <div>
          <div className="text-muted">{deadlineLabel(campaign.deadline, campaign.state)}</div>
          <div className="font-mono text-text">{formatTokenAmount(raised, usdgDecimals, 2)} / {formatTokenAmount(goal, usdgDecimals, 2)} USDG</div>
        </div>
      </div>

      <div className="h-1.5 rounded-full bg-bg/70 border border-line/60 overflow-hidden">
        <div className="h-full bg-grad-chrome transition-[width] duration-700 ease-out" style={{ width: `${pct}%` }} />
      </div>
    </Panel>
  );
}
