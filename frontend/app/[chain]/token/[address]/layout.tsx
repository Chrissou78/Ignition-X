import type { Metadata } from "next";
import { getAddress, isAddress } from "viem";
import { getChainConfig } from "@/config/chains";
import { apexCanonical } from "@/lib/seo/canonical";
import { NOINDEX } from "@/lib/seo/pageMetadata";
import { getTokenSeo } from "@/lib/seo/tokenSeoFetch";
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
  const c = getChainConfig(chain);
  if (!c || c.isTestnet || !isAddress(address)) return generic();
  const t = await getTokenSeo(c.slug, address);
  if (!t) return generic();
  const title = tokenTitle(t);
  const full = `${title}${SUFFIX}`;
  const description = tokenDescription(t, `${c.name} Chain`);
  const canonical = apexCanonical(`/${c.routeSlug}/token/${getAddress(address)}`);
  return {
    title: titled(title),
    description,
    alternates: { canonical },
    robots: { index: true, follow: true },
    openGraph: { title: full, description, url: canonical, siteName: "Ignition X", type: "website" },
    twitter: { card: "summary_large_image", title: full, description },
  };
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
