// The home page counters, computed once on the server and shared by every visitor. get_platform_stats aggregates every
// swap on the chain (3-4 s at ~300k rows); calling it from each browser made every visitor wait that long. Here it
// runs at most once a minute per chain, and a stale value is served immediately while a fresh one is computed in the
// background (stale-while-revalidate), so only the very first request after a restart waits.
import { NextRequest, NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { getChainConfig } from "@/config/chains";
import { registryBySegment } from "@/lib/chainRegistry";

export const dynamic = "force-dynamic";

export interface PlatformStatsPayload {
  coinsLaunched: number;
  coinsGraduated: number;
  volumeEth: number;
  traders: number;
}

const FRESH_MS = 60_000;

type Entry = { value: PlatformStatsPayload | null; at: number; refreshing: Promise<void> | null };
const cache = new Map<string, Entry>();

async function compute(slug: string): Promise<PlatformStatsPayload | null> {
  const chain = getChainConfig(slug);
  if (!chain) return null;
  const { data: row } = await supabase.from("chains").select("id").eq("slug", chain.slug).maybeSingle();
  if (!row) return null;
  const { data, error } = await supabase.rpc("get_platform_stats", { p_chain_id: row.id, p_weth: chain.wethAddress });
  if (error || !data || !data[0]) return null;
  const r = data[0] as { coins_launched: number | string; coins_graduated: number | string; volume_eth: number | string; traders: number | string };
  return {
    coinsLaunched: Number(r.coins_launched),
    coinsGraduated: Number(r.coins_graduated),
    volumeEth: Number(r.volume_eth),
    traders: Number(r.traders),
  };
}

function refresh(slug: string, entry: Entry): Promise<void> {
  if (entry.refreshing) return entry.refreshing;
  entry.refreshing = compute(slug)
    .then((value) => {
      // A failed refresh keeps the last good value rather than blanking the counters.
      if (value) entry.value = value;
      entry.at = Date.now();
    })
    .catch(() => {
      entry.at = Date.now();
    })
    .finally(() => {
      entry.refreshing = null;
    });
  return entry.refreshing;
}

export async function GET(req: NextRequest) {
  const segment = req.nextUrl.searchParams.get("chain") ?? "";
  const entry0 = registryBySegment(segment);
  if (!entry0 || entry0.status !== "live") return NextResponse.json({ stats: null }, { status: 404 });
  const slug = entry0.slug;

  let entry = cache.get(slug);
  if (!entry) {
    entry = { value: null, at: 0, refreshing: null };
    cache.set(slug, entry);
  }
  if (entry.value === null) {
    await refresh(slug, entry); // first request (or every attempt so far failed): wait once
  } else if (Date.now() - entry.at > FRESH_MS) {
    void refresh(slug, entry); // serve the stale value now, refresh in the background
  }
  return NextResponse.json(
    { stats: entry.value },
    { headers: { "cache-control": "public, max-age=30, stale-while-revalidate=60" } },
  );
}
