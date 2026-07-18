import { NextRequest, NextResponse } from "next/server";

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

    // chain-scoped features -> feature.hoodxchange.com[/chain]
    const maybeFeature = segments[0] in CHAIN_FEATURES ? segments[0] : segments[1];
    const maybeChain = segments[0] in CHAIN_FEATURES ? DEFAULT_CHAIN : segments[0];

    if (maybeFeature && CHAIN_FEATURES[maybeFeature]) {
      const chainSegment = maybeChain === DEFAULT_CHAIN ? "" : `/${maybeChain}`;
      const redirectUrl = new URL(
        `https://${maybeFeature}.hoodxchange.com${chainSegment}`,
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

  // Case 3: chain-scoped feature subdomain -> rewrite internally to /[chain]/[feature]
  if (CHAIN_FEATURES[subdomain]) {
    const segments = pathname.split("/").filter(Boolean);
    const chain = segments[0] || DEFAULT_CHAIN;
    const rest = segments[0] ? segments.slice(1) : segments;
    const rewritten = `/${chain}/${CHAIN_FEATURES[subdomain]}${rest.length ? "/" + rest.join("/") : ""}`;
    return NextResponse.rewrite(new URL(rewritten, req.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next|api|favicon.ico).*)"],
};
