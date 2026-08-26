// frontend/app/api/moontok/route.ts
//
// Fetches Moontok's token page and reports whether the token is indexed.
// The parsing, and the reasoning behind scraping at all, is in lib/moontok.ts.
import { NextRequest, NextResponse } from "next/server";
import { isAddress, getAddress } from "viem";
import { getChainConfig } from "@/config/chains";
import { parseMoontokTitle, NOT_LISTED, MoontokResult } from "@/lib/moontok";

/** Long enough that we are a rounding error on their traffic, short enough
 *  that a new listing shows up the same day. */
const CACHE_SECONDS = 1800;
const FETCH_TIMEOUT_MS = 8000;

// A real browser UA: their edge serves the prerendered page to this, and we
// depend on server-rendered markup rather than executing their JavaScript.
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36";

export async function GET(req: NextRequest) {
  const chainSlug = req.nextUrl.searchParams.get("chain");
  const tokenAddress = req.nextUrl.searchParams.get("token");

  if (!chainSlug || !tokenAddress || !isAddress(tokenAddress)) {
    return NextResponse.json({ error: "Invalid chain/token" }, { status: 400 });
  }

  const chainConfig = getChainConfig(chainSlug);
  if (!chainConfig) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  // A chain Moontok doesn't index can never be listed — don't call them.
  if (!chainConfig.moontokSlug) return NextResponse.json(NOT_LISTED);

  const url = `https://moontok.io/en/${chainConfig.moontokSlug}/${getAddress(tokenAddress)}`;

  let result: MoontokResult;
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "text/html" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
    result = res.ok ? parseMoontokTitle(await res.text(), url) : { ...NOT_LISTED, url };
  } catch {
    // Timeout, DNS, Cloudflare challenge, anything. Fail closed.
    result = { ...NOT_LISTED, url };
  }

  return NextResponse.json(result, {
    headers: {
      // Cached even for a negative answer: an unlisted token asked for on
      // every page load is how a scraper becomes a nuisance.
      "cache-control": `public, s-maxage=${CACHE_SECONDS}, stale-while-revalidate=${CACHE_SECONDS * 2}`,
    },
  });
}
