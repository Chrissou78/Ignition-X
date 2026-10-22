import { Nav } from "@/components/Nav";
import { ComingSoonCta } from "@/components/ComingSoonCta";
import { PageChrome } from "@/components/ui/PageChrome";
import { Panel } from "@/components/ui/Panel";
import type { FeatureKey } from "@/config/chains.generated";
import type { RegistryChain } from "@/lib/chainRegistry";
import { defaultLiveChain } from "@/lib/resolveChain";

const FEATURE_NAME: Record<FeatureKey, string> = {
  launchpad: "The launchpad",
  swap: "Swap",
  lock: "The token locker",
  pool: "Liquidity pools",
  disperse: "The multi-sender",
  bet: "Betting and predictions",
  nft: "The NFT launchpad",
  rwa: "Music revenue shares",
  stake: "Staking",
  leaderboard: "The leaderboard",
  calculator: "The profit calculator",
};

const LIVE_TODAY = ["Launch a token", "Swap and bridge", "Stake and earn", "Lock tokens and LP positions", "Provide liquidity", "Multi-sender"];

/** Shown instead of a page when its chain is not live yet, or the chain does not offer that feature yet. A server
 *  component; only the Nav and the button are client components. */
export function ComingSoonChain({ entry, feature }: { entry: RegistryChain; feature?: FeatureKey }) {
  const home = defaultLiveChain();
  const heading = feature ? `${FEATURE_NAME[feature]} is coming to ${entry.name}` : `Ignition X is coming to ${entry.name}`;
  return (
    <PageChrome>
      <Nav activeChainSlug={home.slug} />
      <main className="relative z-10 mx-auto flex min-h-[70vh] w-full max-w-xl items-center px-4 pb-16 pt-28">
        <Panel className="w-full text-center hover:translate-y-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={entry.logo} alt="" width={64} height={64} className="mx-auto mb-5 h-16 w-16" />
          <h1 className="mb-3 font-display text-2xl font-black uppercase leading-tight text-chrome sm:text-3xl">{heading}</h1>
          <p className="mb-6 text-cream">
            Launches, trading and staking will open here once the contracts are deployed on {entry.name}.
          </p>
          <div className="mb-6 rounded-xl border border-line bg-white/[0.03] p-4 text-left">
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-silver">Live today on {home.name}</p>
            <ul className="grid gap-1 text-sm text-cream sm:grid-cols-2">
              {LIVE_TODAY.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col items-center gap-3">
            <ComingSoonCta chainSlug={home.slug} feature={feature} label={`Go to Ignition X on ${home.name}`} />
            <a href="https://x.com/IgnitionXLP" target="_blank" rel="noopener noreferrer" className="text-sm font-bold text-cream underline hover:text-gold-lite">
              Follow @IgnitionXLP for announcements
            </a>
          </div>
        </Panel>
      </main>
    </PageChrome>
  );
}
