import { NextRequest, NextResponse } from "next/server";
import { REGISTRY } from "@/config/chains.generated";
import { FEATURE_SUBDOMAINS, canonicalSubdomain, defaultLiveChain, isLegacyChainSlug, publicSubdomain, routeSlugFor } from "@/lib/chainRegistry";

// Chain identifiers come from the registry (lib/chainRegistry.ts), so coming-soon chains are routable too
// (lock.ignition-x.com/8453 reaches the coming-soon page). The legacy name slug ("base") is redirected to the numeric
// one ("8453") for coming-soon chains too: the coming-soon page resolves both, and one canonical URL per chain keeps
// links and crawlers consistent. Deliberately NOT config/chains.ts: it only knows live chains and would pull every
// contract address into the middleware bundle.

// Feature subdomain -> the feature segment it serves under /[chain]/. They are the same names; PROBETS lives on
// bet.ignition-x.com, and without an entry here a subdomain resolves to the root app and never reaches /[chain]/bet.
const CHAIN_FEATURES: Record<string, string> = Object.fromEntries(FEATURE_SUBDOMAINS.map((f) => [f, f]));

// Internal rewrite target — app/[chain] resolves either identifier via
// getChainConfig, so this stays the name slug and no internal path changes.
const DEFAULT_CHAIN = defaultLiveChain().slug;
// Public-URL comparison. Distinct from the above because the two now live in
// different namespaces: what appears in a URL is the numeric routeSlug.
const DEFAULT_ROUTE_SLUG = routeSlugFor(DEFAULT_CHAIN);
const ROOT_DOMAINS = ["ignition-x.com", "www.ignition-x.com"];

// Single source of truth for "is this segment a chain, not a resource id" —
// pulled from the chain registry so this list can never drift out of sync
// with the chains the rest of the app actually supports (includes
// robinhood-testnet intentionally, since it's a real routable chain, and every coming-soon chain).
// BOTH identifiers. The numeric routeSlug is what public URLs now carry; the
// name slug stays recognised so an existing link is still routable long
// enough to be redirected rather than 404-ing.
const KNOWN_CHAIN_SLUGS = new Set(REGISTRY.flatMap((c) => [c.slug, c.routeSlug]));

// X-Frame-Options/CSP frame-ancestors live here rather than next.config.js's
// headers() — that config only supports path-to-regexp's `:param(regex)`
// syntax, not a bare negative-lookahead "everything except swap" pattern
// the way this file's own matcher (below) can. Two next.config.js header
// blocks whose `source` both matched the swap route were each contributing
// a separate Content-Security-Policy header; browsers INTERSECT multiple
// CSP headers for the same directive (strictest wins), so the swap-specific
// exception was silently never taking effect — confirmed by inspecting the
// actual response headers. Setting it here, once, per-request, with plain
// JS conditionals, has no equivalent ambiguity.
const CSP_DIRECTIVES = (frameAncestors: string) =>
  [
    "default-src 'self'",
    `frame-ancestors ${frameAncestors}`,
    "img-src 'self' https: data: blob:",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://telegram.org",
    // @solana/wallet-adapter-react-ui's own stylesheet @imports a Google
    // Fonts CSS file, which in turn references the actual .woff2 files
    // from fonts.gstatic.com — both need an explicit allowance.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "connect-src 'self' https: wss:",
    "font-src 'self' data: https://fonts.gstatic.com",
  ].join("; ");

function applyFrameHeaders(response: NextResponse, subdomain: string): NextResponse {
  // Only the swap route is embeddable — as a Telegram Mini App, Telegram's
  // own webview loads it in an iframe, so the site-wide DENY would
  // otherwise block the bot entirely. Every other route keeps the strict
  // default (primary clickjacking defense for pages that trigger wallet
  // signatures/on-chain transactions).
  if (subdomain === "swap") {
    response.headers.set(
      "Content-Security-Policy",
      CSP_DIRECTIVES("'self' https://web.telegram.org https://*.telegram.org")
    );
    // Deliberately no X-Frame-Options here — it has no multi-origin form
    // (only DENY/SAMEORIGIN), and modern browsers prioritize CSP's
    // frame-ancestors over it anyway.
  } else {
    response.headers.set("X-Frame-Options", "DENY");
    response.headers.set("Content-Security-Policy", CSP_DIRECTIVES("'none'"));
  }
  return response;
}

export function middleware(req: NextRequest) {
  const host = req.headers.get("host") || "";
  const hostname = host.split(":")[0];
  const { pathname } = req.nextUrl;
  const label = hostname.split(".")[0];
  // The app's name for the host: bridge.ignition-x.com is the swap feature (PUBLIC_SUBDOMAINS).
  const subdomain = canonicalSubdomain(label);

  // A feature whose public host is another name (swap -> bridge): the old host 308s to the same path there, so links,
  // bookmarks and the Telegram Mini App keep working.
  if (hostname.endsWith(".ignition-x.com") && CHAIN_FEATURES[label] && publicSubdomain(label) !== label) {
    const moved = new URL(`https://${publicSubdomain(label)}.ignition-x.com${pathname}${req.nextUrl.search}`);
    return applyFrameHeaders(NextResponse.redirect(moved, 308), subdomain);
  }

  // Case 1: root domain hit with a path that belongs on a subdomain -> redirect out
  if (ROOT_DOMAINS.includes(hostname)) {
    const segments = pathname.split("/").filter(Boolean);

    // chain-scoped features -> feature.ignition-x.com[/chain]/[...rest]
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
      const chainSegment = routeSlugFor(chain) === DEFAULT_ROUTE_SLUG ? "" : `/${routeSlugFor(chain)}`;
      const restSegment = rest.length ? `/${rest.join("/")}` : "";
      const redirectUrl = new URL(
        `https://${publicSubdomain(feature)}.ignition-x.com${chainSegment}${restSegment}`,
        req.url
      );
      return NextResponse.redirect(redirectUrl, 308);
    }

    // Legacy name-based chain segment -> canonical numeric one.
    //
    // /robinhood was the URL reported to OVH as impersonating Robinhood
    // Markets. It is a chain identifier, and the chain id says the same thing
    // without borrowing a company's name. A 308 rather than dropping the old
    // path: existing links, bookmarks and anything already indexed keep
    // working, and the redirect is what tells a crawler the canonical URL has
    // moved.
    if (segments[0] && isLegacyChainSlug(segments[0])) {
      const rewritten = [routeSlugFor(segments[0]), ...segments.slice(1)].join("/");
      const canonical = new URL(`/${rewritten}${req.nextUrl.search}`, req.url);
      return NextResponse.redirect(canonical, 308);
    }
  }

  // Same normalisation on a feature subdomain, so the name slug is retired
  // from every public URL rather than only the apex ones.
  if (CHAIN_FEATURES[subdomain]) {
    const segments = pathname.split("/").filter(Boolean);
    if (segments[0] && isLegacyChainSlug(segments[0])) {
      const rewritten = [routeSlugFor(segments[0]), ...segments.slice(1)].join("/");
      const canonical = new URL(`/${rewritten}${req.nextUrl.search}`, req.url);
      return applyFrameHeaders(NextResponse.redirect(canonical, 308), subdomain);
    }
  }

  // Case 2: chain-scoped feature subdomain -> rewrite internally to /[chain]/[feature]/[...rest]
  // Only consume the first path segment as a chain slug if it's actually
  // a known one — otherwise it's part of the resource path (e.g. a wallet
  // address on the default chain) and must not be swallowed as a chain.
  if (CHAIN_FEATURES[subdomain]) {
    const segments = pathname.split("/").filter(Boolean);
    const firstIsChain = Boolean(segments[0] && KNOWN_CHAIN_SLUGS.has(segments[0]));
    const chain = firstIsChain ? segments[0] : DEFAULT_CHAIN;
    const rest = firstIsChain ? segments.slice(1) : segments;
    const rewritten = `/${chain}/${CHAIN_FEATURES[subdomain]}${rest.length ? "/" + rest.join("/") : ""}`;
    return applyFrameHeaders(NextResponse.rewrite(new URL(rewritten, req.url)), subdomain);
  }

  return applyFrameHeaders(NextResponse.next(), subdomain);
}

export const config = {
  // The trailing `|.*\..*` exclusion is the important addition: any path
  // segment containing a dot (icons/eth.svg, token-fallback.svg, manifest
  // files, etc.) is a static asset request, not a page route — without it,
  // hitting a feature subdomain (swap.ignition-x.com/icons/eth.svg) got
  // rewritten into a nonexistent page path (/robinhood/swap/icons/eth.svg)
  // by the same subdomain logic that rewrites real page routes, 404-ing
  // every local static asset referenced from any feature subdomain.
  matcher: ["/((?!_next|api|favicon.ico|.*\\..*).*)"],
};
