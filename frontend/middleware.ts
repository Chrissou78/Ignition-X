import { NextRequest, NextResponse } from "next/server";
import { chains } from "@/config/chains";

const CHAIN_FEATURES: Record<string, string> = {
  swap: "swap",
  disperse: "disperse",
  create: "create",
  stake: "stake",
  leaderboard: "leaderboard",
  profile: "profile",
};

const DEFAULT_CHAIN = "robinhood";
const ROOT_DOMAINS = ["hoodxchange.com", "www.hoodxchange.com"];

// Single source of truth for "is this segment a chain, not a resource id" —
// pulled from config/chains.ts so this list can never drift out of sync
// with the chains the rest of the app actually supports (includes
// robinhood-testnet intentionally, since it's a real routable chain).
const KNOWN_CHAIN_SLUGS = new Set(chains.map((c) => c.slug));

export function middleware(req: NextRequest) {
  const host = req.headers.get("host") || "";
  const hostname = host.split(":")[0];
  const { pathname } = req.nextUrl;
  const subdomain = hostname.split(".")[0];

  // Case 1: root domain hit with a path that belongs on a subdomain -> redirect out
  if (ROOT_DOMAINS.includes(hostname)) {
    const segments = pathname.split("/").filter(Boolean);

    // /bridge is chain-agnostic -> bridge.hoodxchange.com, no chain segment ever
    if (segments[0] === "bridge") {
      const rest = segments.slice(1);
      const redirectUrl = new URL(
        `https://bridge.hoodxchange.com${rest.length ? "/" + rest.join("/") : ""}`,
        req.url
      );
      return NextResponse.redirect(redirectUrl, 308);
    }

    // chain-scoped features -> feature.hoodxchange.com[/chain]/[...rest]
    // segments[0] being a known feature is unambiguous (chain implied as
    // default). Otherwise, segments[0] is only treated as a chain if it's
    // actually one of ours — this is what stops arbitrary paths like
    // /about from being misread as chain-scoped routes.
    let feature: string | undefined;
    let chain: string = DEFAULT_CHAIN;
    let rest: string[] = [];

    if (segments[0] && CHAIN_FEATURES[segments[0]]) {
      feature = segments[0];
      rest = segments.slice(1);
    } else if (
      segments[0] &&
      KNOWN_CHAIN_SLUGS.has(segments[0]) &&
      segments[1] &&
      CHAIN_FEATURES[segments[1]]
    ) {
      chain = segments[0];
      feature = segments[1];
      rest = segments.slice(2);
    }

    if (feature) {
      const chainSegment = chain === DEFAULT_CHAIN ? "" : `/${chain}`;
      const restSegment = rest.length ? `/${rest.join("/")}` : "";
      const redirectUrl = new URL(
        `https://${feature}.hoodxchange.com${chainSegment}${restSegment}`,
        req.url
      );
      return NextResponse.redirect(redirectUrl, 308);
    }
  }

  // Case 2: bridge.hoodxchange.com -> rewrite internally to /bridge, no chain segment
  if (subdomain === "bridge") {
    const segments = pathname.split("/").filter(Boolean);
    const rewritten = `/bridge${segments.length ? "/" + segments.join("/") : ""}`;
    return NextResponse.rewrite(new URL(rewritten, req.url));
  }

  // Case 3: chain-scoped feature subdomain -> rewrite internally to /[chain]/[feature]/[...rest]
  // Only consume the first path segment as a chain slug if it's actually
  // a known one — otherwise it's part of the resource path (e.g. a wallet
  // address on the default chain) and must not be swallowed as a chain.
  if (CHAIN_FEATURES[subdomain]) {
    const segments = pathname.split("/").filter(Boolean);
    const firstIsChain = Boolean(segments[0] && KNOWN_CHAIN_SLUGS.has(segments[0]));
    const chain = firstIsChain ? segments[0] : DEFAULT_CHAIN;
    const rest = firstIsChain ? segments.slice(1) : segments;
    const rewritten = `/${chain}/${CHAIN_FEATURES[subdomain]}${rest.length ? "/" + rest.join("/") : ""}`;
    return NextResponse.rewrite(new URL(rewritten, req.url));
  }

  return NextResponse.next();
}

export const config = {
  // The trailing `|.*\..*` exclusion is the important addition: any path
  // segment containing a dot (icons/eth.svg, token-fallback.svg, manifest
  // files, etc.) is a static asset request, not a page route — without it,
  // hitting a feature subdomain (swap.hoodxchange.com/icons/eth.svg) got
  // rewritten into a nonexistent page path (/robinhood/swap/icons/eth.svg)
  // by the same subdomain logic that rewrites real page routes, 404-ing
  // every local static asset referenced from any feature subdomain.
  matcher: ["/((?!_next|api|favicon.ico|.*\\..*).*)"],
};
