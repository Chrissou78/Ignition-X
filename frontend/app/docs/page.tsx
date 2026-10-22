"use client";

// Chain-agnostic user documentation — how the whole app works, not one
// chain's data, so this lives at the root domain's /docs (see
// lib/routes.ts's docsHref) rather than under a [chain] segment or its own
// feature subdomain. The registry's default live chain is just what Nav needs
// something to build its feature links against.
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { defaultLiveChain } from "@/lib/chainRegistry";
import { Panel } from "@/components/ui/Panel";
import { isV2EnabledAnywhere } from "@/lib/v2/listing";

const SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "launch", label: "Launching a token" },
  { id: "swap", label: "Swap" },
  { id: "cross-chain", label: "Cross-chain swap" },
  { id: "pool", label: "LP Pool" },
  { id: "disperse", label: "Disperse" },
  { id: "stake", label: "Staking & rewards" },
  { id: "leaderboard", label: "Top Ignitor & leaderboard" },
  { id: "rugged", label: "Rugged projects & CTOs" },
  { id: "fees", label: "Where fees go" },
  { id: "v2", label: "Ignition X V2" },
  { id: "calculator", label: "Profit calculator" },
  { id: "nft", label: "NFT Launchpad" },
  { id: "rwa", label: "RWA" },
  { id: "faq", label: "FAQ" },
];

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      <Panel>
        <h2 className="font-display font-black uppercase text-xl mb-3 text-ignite">{title}</h2>
        <div className="space-y-3 text-sm text-cream/90 leading-relaxed">{children}</div>
      </Panel>
    </section>
  );
}

export default function DocsPage() {
  // Nothing about Ignition X V2 is published while the V2 switch is off: not the section and not its nav entry.
  const v2On = isV2EnabledAnywhere();
  const sections = SECTIONS.filter((s) => s.id !== "v2" || v2On);
  return (
    <PageChrome>
      <Nav activeChainSlug={defaultLiveChain().slug} />
      <main className="max-w-6xl mx-auto px-4 pt-28 pb-20">
        <div className="mb-10">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Docs</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98] mb-3">
            How Ignition X works
          </h1>
          <p className="text-muted max-w-2xl">
            A launchpad and DEX built on Robinhood Chain — fair-launch tokens with a bonding curve seeded straight
            into a real, permanently-locked Uniswap V3 pool, plus cross-chain swaps, staking, and rewards for
            builders and holders. This page covers what every feature does and how to use it.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-8">
          <nav className="hidden lg:block">
            <div className="sticky top-24 space-y-1 text-sm">
              {sections.map((s) => (
                <a
                  key={s.id}
                  href={`#${s.id}`}
                  className="block px-3 py-1.5 rounded-lg text-muted hover:text-chrome hover:bg-white/5 transition-colors"
                >
                  {s.label}
                </a>
              ))}
            </div>
          </nav>

          <div className="space-y-6 min-w-0">
            <Section id="overview" title="Overview">
              <p>
                Ignition X lets anyone launch a token with no presale and no team allocation — every token starts on
                a bonding curve, and as people buy, the price rises along a fixed curve until the launch
                &ldquo;graduates&rdquo; into a fully-formed, permanently-locked Uniswap V3 liquidity position. There&rsquo;s no
                separate migration step: the pool is live and tradeable from the very first block.
              </p>
              <p>
                At launch the creator picks where that token&rsquo;s trading fees go. Either its own dedicated
                staking pool — funded entirely by that token&rsquo;s own fees, so rewards aren&rsquo;t shared
                platform-wide but specific to whoever holds and stakes that particular token — or to the
                creator, who claims them manually. The choice is fixed at launch, and it&rsquo;s shown on the
                token&rsquo;s page either way.
              </p>
              <ul className="list-disc list-inside space-y-1 text-muted">
                <li><strong className="text-cream">Launch</strong> — create a token, gas-only, no presale.</li>
                <li><strong className="text-cream">Swap</strong> — trade any token, same-chain or bridged in from another chain entirely.</li>
                <li><strong className="text-cream">Pool</strong> — view or add liquidity once a launch has graduated.</li>
                <li><strong className="text-cream">Disperse</strong> — send tokens to many wallets in one transaction.</li>
                <li><strong className="text-cream">Stake</strong> — stake a token you hold to earn a share of its own trading fees.</li>
                <li><strong className="text-cream">Leaderboard</strong> — see the top projects and top builders, ranked by real on-chain activity.</li>
              </ul>
            </Section>

            <Section id="launch" title="Launching a token">
              <p>
                Head to <strong className="text-cream">Launch Pad</strong> and fill in the three steps — identity (logo,
                name, ticker, description), look &amp; socials (banner, website, X, Telegram, Discord and any other
                links), and launch (an optional first buy, and where the trading fees go). The card beside the form
                shows your token as it will appear, with the full cost, before you sign anything. Launching costs gas
                plus a small platform launch fee — there&rsquo;s no presale round and no tokens set aside for the team;
                the deployer can optionally make a first buy in the same transaction as the launch itself, at the very
                start of the curve. Every token is paired with ETH.
              </p>
              <p>
                Every launch mints the full supply (1,000,000,000 tokens) directly into a single-sided Uniswap V3
                position on a fixed bonding curve. As buys come in, the price climbs the curve automatically — there&rsquo;s
                no separate order book or AMM formula to reason about, just the same concentrated-liquidity math
                Uniswap V3 already uses.
              </p>
              <p>
                A launch&rsquo;s status on the main page reflects real net ETH contributed to the pool so far:
              </p>
              <ul className="list-disc list-inside space-y-1 text-muted">
                <li><strong className="text-cream">New</strong> — launched in the last 24 hours.</li>
                <li><strong className="text-cream">Graduating</strong> — passed 2 ETH of net contribution.</li>
                <li><strong className="text-cream">Graduated</strong> — passed 4.2 ETH of net contribution (roughly 80% of supply sold out of the curve, ~20% remains permanently in the LP).</li>
              </ul>
              <p className="text-muted">
                There&rsquo;s no on-chain &ldquo;migration&rdquo; moment — graduated just means the curve has progressed far
                enough that the frontend labels it that way. The pool has been live and tradeable since block one
                either way.
              </p>
            </Section>

            <Section id="swap" title="Swap">
              <p>
                The Swap page finds the best route across every pool automatically, and handles wrapping/unwrapping
                ETH↔WETH and multi-hop routes transparently — you never have to think about which pool or how many
                hops a trade takes.
              </p>
              <p>
                Pick what you&rsquo;re paying with under <strong className="text-cream">You pay</strong>, what you want under{" "}
                <strong className="text-cream">You receive</strong>, and use the 10/25/50/MAX shortcuts to size the trade
                against your balance. Clicking MAX on a native token (ETH, etc.) automatically holds back a small
                reserve so you don&rsquo;t empty your wallet of the gas needed to actually send the transaction. Slippage
                tolerance is adjustable (default presets or a custom %) — a trade that would move the price beyond
                that tolerance reverts instead of executing at a worse price than you agreed to.
              </p>
            </Section>

            <Section id="cross-chain" title="Cross-chain swap">
              <p>
                Bridging in from another chain works the same Swap page — just pick a different chain under{" "}
                <strong className="text-cream">From</strong> (Ethereum, Arbitrum, Base, Solana, and others), and the
                destination token on Robinhood Chain under <strong className="text-cream">To</strong>. Routing across
                chains is handled by LI.FI, which finds a real bridge + swap path and shows you the full route before
                you confirm.
              </p>
              <p>
                A cross-chain swap is a multi-step process under the hood — approve, bridge, and (if the destination
                token isn&rsquo;t ETH) a second local swap once funds land — the page walks you through each step and
                shows live progress rather than one long spinner.
              </p>
              <p className="text-muted">
                Every bridge path has its own minimum viable amount (it depends on the specific route LI.FI finds,
                and can differ by token and chain) — if an amount is too small for any available route, a warning
                appears under the From box telling you to try a larger amount, rather than the swap silently failing.
              </p>
            </Section>

            <Section id="pool" title="LP Pool">
              <p>
                Every launch&rsquo;s liquidity position is single-sided and locked permanently in the platform&rsquo;s
                FeeLocker contract from the moment it launches — there&rsquo;s no separate LP token to hold, withdraw, or
                rug. The Pool page shows current pool depth, price, and the fee tier for any launch, so you can see
                exactly how much real liquidity backs a token at any time.
              </p>
            </Section>

            <Section id="disperse" title="Disperse">
              <p>
                Multi-Sender lets you send a token (or native ETH) to many wallet addresses in a single transaction —
                useful for airdrops, team distributions, or paying out a list of wallets at once. Paste in
                recipients and amounts, review the total, and confirm once. A small flat fee applies per disperse
                transaction.
              </p>
            </Section>

            <Section id="stake" title="Staking & rewards">
              <p>
                A launch that chose staking gets its own dedicated pool — not a platform-wide one. Stake the
                project token to start earning a share of that token&rsquo;s own trading fees, split between the token
                itself and WETH, funded purely by real swap activity on that specific token.
              </p>
              <p>
                Launches that chose creator fees have no staking pool, and their Stake page says so — unless the
                community took the project over (see CTOs below), in which case it gets a staking pool and its fees go
                to stakers. The tag under each project&rsquo;s logo on the main page tells you which:{" "}
                <strong className="text-cream">Stakers</strong> or <strong className="text-cream">Creator</strong>. Check it
                before buying a token expecting to stake it.
              </p>
              <p>
                Rewards accrue continuously; unstaking returns your staked balance, and any converted bonus rewards
                follow their own unlock schedule shown on the Stake page for that token.
              </p>
            </Section>

            <Section id="leaderboard" title="Top Ignitor & leaderboard">
              <p>
                <strong className="text-cream">Top Ignitor</strong> (shown at the top of the main page&rsquo;s board) is
                whichever launch currently has the single highest trending score on the platform. Half the score is
                the last seven days and half is the lifetime record, so the crown is something a new launch can win
                rather than a title the first big project keeps forever. The five parts are 7-day volume (30%),
                7-day trades (20%), all-time volume (20%), all-time-high market cap (15%) and holders (15%) — each
                compared against whichever launch is currently highest on that one metric. A launch that&rsquo;s #1 on
                every metric scores a perfect 1.0; one with no activity scores 0.
              </p>
              <p>
                <strong className="text-cream">&ldquo;Holders&rdquo; means real holders.</strong> Only wallets holding at
                least a millionth of the supply count. Without that floor, an airdrop to thousands of empty wallets
                reads as a huge community: one token showed 41,041 holders who between them held 0.02% of the supply,
                and that number alone was deciding the crown.
              </p>
              <p>
                The <strong className="text-cream">Leaderboard</strong> page has two views: a paginated{" "}
                <strong className="text-cream">Projects</strong> ranking (same trending score, showing ATH market cap,
                volume, holders, and total burnt per project) and a <strong className="text-cream">Builders</strong>{" "}
                ranking, which sums those same four metrics across every launch a given creator wallet has shipped
                and ranks builders cumulatively.
              </p>
            </Section>

            <Section id="rugged" title="Rugged projects & CTOs">
              <p>
                Liquidity itself can never be pulled — as covered in the FAQ below, every launch&rsquo;s LP position is
                locked permanently, with no withdraw path at all. &ldquo;Rugged&rdquo; here means something different: the
                platform team has looked into a project and determined the original team abandoned it — gone dark,
                stopped engaging, or otherwise acted in bad faith — not a technical exploit of the launch mechanism
                itself.
              </p>
              <p>
                A project the team has flagged this way shows a{" "}
                <strong className="text-cream">⚠️ Rugged</strong> badge on the{" "}
                <strong className="text-cream">Leaderboard</strong> page, on both the project&rsquo;s own row (Projects tab)
                and on its creator&rsquo;s row (Builders tab) — a wallet with even one flagged launch carries the badge
                there too, since the point is warning people about the builder&rsquo;s track record, not just that one
                token.
              </p>
              <p>
                <strong className="text-cream">Community takeover (CTO):</strong> a rugged or abandoned project isn&rsquo;t
                necessarily dead — a community can pick it up. When the platform team activates a CTO:
              </p>
              <ul className="list-disc list-inside space-y-1 text-muted">
                <li>
                  the project&rsquo;s trading fees go to <strong className="text-cream">stakers</strong> for good — if it was a
                  creator-fee launch, it gets a staking pool and the creator stops receiving new fees;
                </li>
                <li>
                  the community&rsquo;s description and links replace the original team&rsquo;s, and the original deployer can no
                  longer edit the project&rsquo;s info (the platform team can still update it, including the logo and
                  banner, on the community&rsquo;s behalf);
                </li>
                <li>
                  a gold <strong className="text-cream">CTO</strong> tag appears on the project&rsquo;s card and token page, with
                  the date and the reason for the takeover.
                </li>
              </ul>
              <p>
                A CTO is one-way: it can&rsquo;t be reversed. Fees already collected into the creator&rsquo;s vault before the
                takeover remain claimable by the original creator; everything after goes to stakers. Reach out to the
                team directly to request one.
              </p>
            </Section>

            <Section id="fees" title="Where fees go">
              <p>
                Every trade&rsquo;s LP fees split automatically on-chain, read live from the FeeLocker contract — nobody
                has a discretionary cut sitting in the middle. By default:
              </p>
              <ul className="list-disc list-inside space-y-1 text-muted">
                <li><strong className="text-cream">Project token fees</strong>: 50% burned (supply reduction, gone forever) · 50% to rewards.</li>
                <li><strong className="text-cream">ETH-side fees</strong>: 50% to rewards · 50% to the platform.</li>
              </ul>
              <p>
                &ldquo;Rewards&rdquo; is one of two destinations, chosen by the creator when the token launches and
                fixed from then on:
              </p>
              <ul className="list-disc list-inside space-y-1 text-muted">
                <li>
                  <strong className="text-cream">Staking pool</strong> — anyone holding the token can stake it and
                  earn that share continuously.
                </li>
                <li>
                  <strong className="text-cream">Creator fees</strong> — the share accrues to the creator, who claims
                  it manually. The platform takes 5% of each claim; there is no staking on these launches.
                </li>
              </ul>
              <p className="text-muted">
                The burn and the platform share are identical under both. The only thing that changes is who
                receives the middle slice. Each project&rsquo;s card on the main page and its token page carry a{" "}
                <strong className="text-cream">Stakers</strong> or <strong className="text-cream">Creator</strong> tag, read
                from the chain, so you can see which one applies. The only way a launch&rsquo;s choice changes after
                launch is a community takeover, which always moves it to stakers.
              </p>
              <p>
                Burns include both fees the FeeLocker itself routes to the zero address automatically, and any
                spontaneous burn a holder sends directly to the dead address — both count as permanently removed
                supply and both show up in a token&rsquo;s burn history.
              </p>
              <p className="text-muted">
                Fee distribution isn&rsquo;t manual — anyone can trigger it early via the &ldquo;Claim fees now&rdquo; button on a
                token&rsquo;s page (it&rsquo;s permissionless on-chain), or it happens automatically on a scheduled interval
                either way.
              </p>
            </Section>

            {v2On && (
            <Section id="v2" title="Ignition X V2">
              <p>
                Ignition X V2 is the second kind of launch, built on Uniswap V4. A V2 token is marked with a blue
                <strong className="text-cream"> V2</strong> badge and the currency it trades against, wherever it is listed.
                The sections above describe the original launches, which are unchanged.
              </p>

              <p className="pt-1 text-cream font-bold">Pairs and pricing</p>
              <p>
                A V2 token is paired with ETH, USDG or cbBTC, chosen at launch. Amounts of the pair are always shown in
                that currency&rsquo;s own symbol and decimals — a USDG pair is quoted in USDG, never in ETH. A pair other
                than ETH is priced from a 30-minute on-chain average of its price against ETH, read when the launch is
                created, so the token starts at the same value in ETH terms whichever pair is picked. The full supply
                (1,000,000,000 tokens) starts in a single-sided position, and the launch graduates at 4.2 ETH of value.
              </p>

              <p className="pt-1 text-cream font-bold">Cost of launching</p>
              <p>
                A launch costs a 0.0005 ETH creation fee plus gas, and a wallet can launch once an hour. The creator can add a
                first buy in the same transaction as the launch.
              </p>

              <p className="pt-1 text-cream font-bold">Fees and where they go</p>
              <ul className="list-disc list-inside space-y-1 text-muted">
                <li>
                  <strong className="text-cream">1% on every trade</strong> — half of it (0.5%) goes to the platform and the other
                  half (0.5%) to the destination the creator chose at launch: the token&rsquo;s stakers, the creator, or a
                  buy-back that burns the token.
                </li>
                <li>
                  <strong className="text-cream">Creator tax, 0–3%</strong> — an optional extra fee on every trade, set at launch,
                  paid to a destination the creator chooses (stakers, the creator or burn). It is shown on the token&rsquo;s page.
                </li>
                <li>
                  Fees wait in escrow until someone pays them out: anyone can press <strong className="text-cream">Distribute fees</strong> on
                  a token&rsquo;s page, and it only ever pays what is owed to where it is owed. A buy-back burn can spend only a capped
                  amount per call, so a large balance is burned over several calls.
                </li>
                <li>
                  A community takeover (CTO) moves a V2 launch&rsquo;s fees to its stakers for good. The V2 contracts are owned
                  by a multisig, so a takeover is executed there, not from the website. Fees already booked to the creator
                  before the takeover stay claimable by them.
                </li>
              </ul>

              <p className="pt-1 text-cream font-bold">Snipe tax</p>
              <p>
                To blunt bots that buy in the first block, a buy during the first 3 seconds after launch pays a stepped tax,
                taken in the launched token and sent to the platform: <strong className="text-cream">99%</strong> in the first second,{" "}
                <strong className="text-cream">66%</strong> in the second, <strong className="text-cream">33%</strong> in the third,
                and <strong className="text-cream">0%</strong> after that. It applies to buys only — selling is never taxed this way.
                The token page warns you while the window is open and lets you set a floor for what you will accept.
              </p>

              <p className="pt-1 text-cream font-bold">Whitelist</p>
              <p>
                A creator can whitelist up to 10 wallets that skip the snipe tax. The list is public — it is shown on the
                token&rsquo;s page and recorded on-chain — because it is a real advantage and holders should be able to see who
                has it. A whitelisted wallet can buy on behalf of other wallets, so check the list before you rely on a
                launch&rsquo;s opening trades being evenly spread.
              </p>

              <p className="pt-1 text-cream font-bold">Stealth launch</p>
              <p>
                A creator can keep a launch in stealth for up to 60 minutes. While it lasts the token is hidden from every list —
                the main page, the leaderboard, the token pickers and the creator&rsquo;s own lists too — but it is live and
                tradeable, and its direct link works from the first second, so a creator can share it with chosen people first.
                When the window ends it appears in the lists like any other launch.
              </p>

              <p className="pt-1 text-cream font-bold">Staking a V2 token</p>
              <p>
                Stake, unstake and claim all work like the original staking pools with one rule worth knowing: every one of
                them pays out the fees already waiting <em>before</em> it changes anything (harvest first), so a new staker
                cannot take a share of fees earned before they arrived. That is why the first stake into a pool with a
                backlog costs more gas. If a payout to the pool is blocked, staking pauses with a clear message until it
                clears, while unstake and claim keep working so you can always get out.
              </p>
            </Section>
            )}

            <Section id="calculator" title="Profit calculator">
              <p className="text-muted">
                Available on every chain&rsquo;s main page (&ldquo;Profit Calculator&rdquo; tile) — pick a token, enter an ETH
                amount, and see the estimated tokens you&rsquo;d receive today plus a projected value at any market cap you
                choose (defaults to that token&rsquo;s graduation market cap, but you can drag past it). Pre-graduation output
                is exact bonding-curve math; everything else — future market cap, staking yield — is a projection, not a
                promise. Purely informational, not financial advice.
              </p>
            </Section>

            <Section id="nft" title="NFT Launchpad">
              <p className="text-muted">
                Create a collection with a fixed mint price and supply — buyers mint directly (no bonding curve, unlike
                the token launchpad), then resell on the marketplace afterward with an optional creator royalty (up to
                10%, paid automatically on marketplace sales — a plain wallet-to-wallet transfer outside the
                marketplace can&rsquo;t be forced to pay it, a limitation of the royalty standard itself, not this
                platform). Reachable via the &ldquo;NFT Launchpad&rdquo; tile on the main page.
              </p>
            </Section>

            <Section id="rwa" title="RWA">
              <p className="text-muted">
                Coming soon — tokenizing and trading real-world assets, including NFT-backed asset lines and
                fractionalized ownership. In active development; this section will be filled in once it launches.
              </p>
            </Section>

            <Section id="faq" title="FAQ">
              <p><strong className="text-cream">Is there a presale or team allocation?</strong><br />No — every launch starts at the bottom of the bonding curve with the full supply already in the pool. The deployer can make a first buy in the same transaction as the launch, same as anyone else can immediately after.</p>
              <p><strong className="text-cream">Can liquidity be pulled/rugged?</strong><br />No — the LP position is minted directly into the FeeLocker contract on launch and has no withdraw/transfer path. It&rsquo;s locked for the life of the token.</p>
              <p><strong className="text-cream">What determines a token&rsquo;s price?</strong><br />The bonding curve&rsquo;s own concentrated-liquidity math up to graduation, and normal Uniswap V3 pool pricing (supply/demand from real trades) after — there&rsquo;s no manual price-setting at any point.</p>
              <p><strong className="text-cream">Why did my cross-chain swap need two confirmations?</strong><br />A bridge into a non-ETH token is two steps: the bridge leg itself, then a local swap once funds land on Robinhood Chain. Both need a wallet signature.</p>
            </Section>
          </div>
        </div>
      </main>
    </PageChrome>
  );
}
