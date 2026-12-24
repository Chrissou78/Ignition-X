// Full disclaimer and trademark notice.
//
// A static route, deliberately: /disclaimer is matched by Next before the
// /[chain] dynamic segment, and middleware.ts leaves it alone on the apex
// domain (it is neither a CHAIN_FEATURES entry nor a known chain slug, so
// Case 1 does not redirect it). Feature subdomains rewrite every path into
// /[chain]/[feature]/..., which is why SiteDisclaimer links here with an
// absolute https://ignition-x.com URL rather than a relative one.
import type { Metadata } from "next";
import { PageChrome } from "@/components/ui/PageChrome";
import { DEFAULT_OG_IMAGE } from "@/lib/seo/pageMetadata";

const title = "Disclaimer & Trademark Notice";
const description =
  "Ignition X is an independent project, not affiliated with, endorsed by, or operated by Robinhood Markets, Inc. Ignition X has no user accounts and never requests passwords, credentials or personal identification.";

export const metadata: Metadata = {
  title,
  alternates: { canonical: "https://ignition-x.com/disclaimer" },
  description,
  openGraph: { url: "https://ignition-x.com/disclaimer", title, description, images: [DEFAULT_OG_IMAGE] },
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-bold uppercase tracking-wide text-gold-lite">{title}</h2>
      <div className="space-y-2 text-sm text-muted leading-relaxed">{children}</div>
    </section>
  );
}

export default function DisclaimerPage() {
  return (
    <PageChrome>
      <main className="max-w-3xl mx-auto px-4 py-10 space-y-8">
        <header className="space-y-2">
          <h1 className="text-2xl font-black text-cream">Disclaimer &amp; Trademark Notice</h1>
          <p className="text-xs text-muted">Last updated 3 September 2026</p>
        </header>

        <Section title="No affiliation with Robinhood Markets, Inc.">
          <p>
            Ignition X is an independent, community-built project. It is{" "}
            <span className="text-cream font-bold">
              not affiliated with, endorsed by, sponsored by, or operated by
            </span>{" "}
            Robinhood Markets, Inc., Robinhood Financial LLC, Robinhood Crypto LLC, or any
            of their subsidiaries or affiliates.
          </p>
          <p>
            No relationship, partnership, authorisation or approval of any kind exists or
            is implied between Ignition X and Robinhood Markets, Inc. Nothing on this site
            should be read as originating from that company.
          </p>
        </Section>

        <Section title="Why the word appears at all">
          <p>
            Ignition X is an application deployed on a public blockchain network known as
            Robinhood Chain. Identifying which network an application runs on is
            necessary information for anyone using it — a wallet must be connected to the
            correct network, and funds sent to the wrong one can be lost.
          </p>
          <p>
            Where the site displays &ldquo;Robinhood Chain&rdquo; it refers only to that
            blockchain network. Those names, and any related trademarks and logos, are the
            property of their respective owners. Ignition X claims no rights in them and
            uses them solely to identify the network.
          </p>
          <p>
            URLs on this site identify the network by its numeric EIP-155 chain id rather
            than by name — <code className="font-mono text-cream">/4663</code> for mainnet
            and <code className="font-mono text-cream">/46630</code> for the test network.
            The chain id is what a wallet actually switches to, so it is both the more
            precise identifier and one that does not reproduce anyone&rsquo;s name.
          </p>
        </Section>

        <Section title="No accounts, no credentials, no personal data">
          <p>
            Ignition X has{" "}
            <span className="text-cream font-bold">no user accounts and no login</span>. There
            is nothing to sign up for and nothing to sign in to.
          </p>
          <p>
            Ignition X will never ask you for a password, account credentials, a
            two-factor code, government identification, a card or bank account number, or a
            wallet seed phrase or private key. No page on this site requests or accepts any
            of these. If you ever encounter a page claiming to be Ignition X and asking for
            any of them, it is not us — do not enter anything, and treat it as fraudulent.
          </p>
          <p>
            All interaction happens through a self-custodial wallet that you control. You
            approve every transaction in your own wallet software, and Ignition X never
            holds your keys.
          </p>
        </Section>

        <Section title="No financial advice">
          <p>
            Nothing on this site is investment, financial, legal or tax advice, and nothing
            here is a recommendation to buy or sell any asset. Tokens launched or traded
            through Ignition X are created by third parties, not by Ignition X, and are
            not vetted, endorsed or guaranteed by it. Digital assets are volatile and you
            can lose the entire value of what you put in.
          </p>
        </Section>

        <Section title="Contact">
          <p>
            For trademark, abuse or security enquiries, including anything on this page,
            contact{" "}
            <a href="mailto:contact@ignition-x.com" className="text-gold-lite hover:text-gold underline">
              contact@ignition-x.com
            </a>
            . Reports are read and acted on.
          </p>
        </Section>
      </main>
    </PageChrome>
  );
}
