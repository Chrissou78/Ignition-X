// middleware.ts
import { NextRequest, NextResponse } from "next/server";

const SUBDOMAIN_FEATURES: Record<string, string> = {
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

  // Case 1: root domain hit with a feature path -> redirect to subdomain
  if (ROOT_DOMAINS.includes(hostname)) {
    const segments = pathname.split("/").filter(Boolean);
    // supports both /stake and /robinhood/stake
    const maybeFeature = segments[0] in SUBDOMAIN_FEATURES ? segments[0] : segments[1];
    const maybeChain = segments[0] in SUBDOMAIN_FEATURES ? DEFAULT_CHAIN : segments[0];

    if (maybeFeature && SUBDOMAIN_FEATURES[maybeFeature]) {
      const chainSegment = maybeChain === DEFAULT_CHAIN ? "" : `/${maybeChain}`;
      const redirectUrl = new URL(
        `https://${maybeFeature}.hoodxchange.com${chainSegment}`,
        req.url
      );
      return NextResponse.redirect(redirectUrl, 308);
    }
  }

  // Case 2: subdomain hit -> rewrite internally to /[chain]/[feature] (existing logic)
  const subdomain = hostname.split(".")[0];
  if (SUBDOMAIN_FEATURES[subdomain]) {
    const segments = pathname.split("/").filter(Boolean);
    const chain = segments[0] || DEFAULT_CHAIN;
    const rest = segments[0] ? segments.slice(1) : segments;
    const rewritten = `/${chain}/${SUBDOMAIN_FEATURES[subdomain]}${rest.length ? "/" + rest.join("/") : ""}`;
    return NextResponse.rewrite(new URL(rewritten, req.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next|api|favicon.ico).*)"],
};

