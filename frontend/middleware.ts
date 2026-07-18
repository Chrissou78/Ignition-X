import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Maps a feature subdomain to the app's internal route segment.
// Add new entries here as new feature subdomains are created —
// no other file needs to change for a new subdomain to work.
const SUBDOMAIN_FEATURES: Record<string, string> = {
  swap: "swap",
  disperse: "disperse",
  create: "create",
  stake: "stake",
  leaderboard: "leaderboard",
  profile: "profile",
};

const DEFAULT_CHAIN = "robinhood";
const KNOWN_CHAINS = ["robinhood"]; // extend as new chains launch, e.g. "base", "polygon", "solana"

export function middleware(request: NextRequest) {
  const host = request.headers.get("host") || "";
  const subdomain = host.split(".")[0];

  const feature = SUBDOMAIN_FEATURES[subdomain];
  if (!feature) {
    // Not a recognized feature subdomain (main domain, supabase, www, etc.) — pass through untouched.
    return NextResponse.next();
  }

  const url = request.nextUrl.clone();
  const segments = url.pathname.split("/").filter(Boolean);

  // segments[0], if present, is treated as the chain slug (e.g. "/base" -> base chain).
  const maybeChain = segments[0];
  const chain = KNOWN_CHAINS.includes(maybeChain) ? maybeChain : DEFAULT_CHAIN;

  // Whatever came after the chain slug (if any) is preserved and appended,
  // so deep links like swap.hoodxchange.com/robinhood/some-token still work.
  const rest = KNOWN_CHAINS.includes(maybeChain) ? segments.slice(1) : segments;

  url.pathname = `/${chain}/${feature}${rest.length ? "/" + rest.join("/") : ""}`;

  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api).*)"],
};
