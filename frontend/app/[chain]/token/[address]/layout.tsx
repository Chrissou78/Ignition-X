import type { Metadata } from "next";
import { FeatureGate } from "@/components/FeatureGate";
import { getAddress, isAddress } from "viem";
import { featureAvailable } from "@/lib/chainRegistry";
import { resolveChain } from "@/lib/resolveChain";
import { apexCanonical } from "@/lib/seo/canonical";
import { NOINDEX } from "@/lib/seo/pageMetadata";
import { comingSoonMetadata } from "@/lib/seo/routeMetadata";
import { getTokenSeoResult } from "@/lib/seo/tokenSeoFetch";
import { tokenDescription, tokenTitle } from "@/lib/seo/tokenSeo";

type Params = { params: Promise<{ chain: string; address: string }> };

// A nested layout's plain-string title resets the root "%s | Ignition X" template, so the title goes down as an
// absolute one that carries the template on (same mechanism as withTitleTemplate in lib/seo/pageMetadata.ts).
const SUFFIX = " | Ignition X";
const titled = (title: string) => ({ absolute: `${title}${SUFFIX}`, template: `%s${SUFFIX}` });

// Unknown chain, bad address, unknown/hidden/stealth token, testnet: generic title, noindex, and NOINDEX clears the
// board's canonical (/[chain]/layout.tsx) that this route would otherwise inherit.
const generic = (): Metadata => ({ title: titled("Token"), ...NOINDEX });

// The share image comes from ./opengraph-image.tsx (and ./twitter-image.tsx), so openGraph/twitter here carry no images.
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { chain, address } = await params;
  const resolved = resolveChain(chain);
  // A chain that is not live, or that has no launchpad, shows the coming-soon panel here (see the layout below).
  if (resolved.kind === "coming-soon") return comingSoonMetadata(resolved.entry);
  if (resolved.kind === "live" && !featureAvailable(resolved.entry, "launchpad")) return comingSoonMetadata(resolved.entry, "launchpad");
  if (resolved.kind !== "live" || resolved.config.isTestnet || !isAddress(address)) return generic();
  const c = resolved.config;
  const r = await getTokenSeoResult(c.slug, address);
  if (r.kind === "notPublic") return generic();
  const canonical = apexCanonical(`/${c.routeSlug}/token/${getAddress(address)}`);
  // A database blip says nothing about the token: keep it indexable (its own canonical, a plain title) rather than
  // dropping a public page from the index. The next successful read, within minutes, brings the real title.
  if (r.kind === "error") {
    return { title: titled("Token"), alternates: { canonical }, robots: { index: true, follow: true } };
  }
  const t = r.seo;
  const title = tokenTitle(t);
  const full = `${title}${SUFFIX}`;
  const description = tokenDescription(t);
  return {
    title: titled(title),
    description,
    alternates: { canonical },
    robots: { index: true, follow: true },
    openGraph: { title: full, description, url: canonical, siteName: "Ignition X", type: "website" },
    twitter: { card: "summary_large_image", title: full, description },
  };
}

export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} feature="launchpad">
      {children}
    </FeatureGate>
  );
}
