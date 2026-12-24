// Self-healing sync for public.launch_metadata's on-chain-sourced columns
// (logo_url/description/website_url/twitter_url/telegram_url/discord_url)
// — LaunchToken.sol stores logo/description/socials on-chain at construction
// time (see contracts/LaunchToken.sol's own doc comment: "metadata is
// portable and doesn't depend on any off-chain database"), but the main
// page's TokenCard/TopIgnitor cards only ever read launch_metadata.logo_url
// from Supabase, with no on-chain fallback the way the token detail page has
// (app/[chain]/token/[address]/page.tsx's mergedMetadata always prefers
// getTokenInfo() over the DB row). If the optimistic save-metadata call after
// a launch ever failed (network blip, the tab closing mid-upload, etc.), that
// project's card silently shows no logo forever — nothing ever retries it.
//
// This job finds exactly those broken rows (logo_url null or missing
// entirely) and heals them by reading the token's own on-chain truth —
// covers both new failures going forward and every already-broken launch
// today in one pass. banner_url/extra_socials are untouched (no on-chain
// equivalent, see the token page's own comment on the same point).
//
// It only ever FILLS GAPS: a missing row is inserted (ON CONFLICT DO NOTHING), and on an existing row only the
// columns that are still null are set, each with a "where that column is null" guard. A description or link a
// creator (or an admin) saved later is never overwritten. Every URL is https-only (lib/launchMetadataFill.ts).
import { createPublicClient, getAddress } from "viem";
import { rpcTransport } from "./lib/rpcTransport.js";
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";
import { fillPatch, onChainColumns, type FillableColumn } from "./lib/launchMetadataFill.js";

const launchTokenGetInfoAbi = [
  {
    type: "function",
    name: "getTokenInfo",
    inputs: [],
    stateMutability: "view",
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "deployer", type: "address" },
          { name: "logo", type: "string" },
          { name: "description", type: "string" },
          {
            name: "socials",
            type: "tuple",
            components: [
              { name: "telegram", type: "string" },
              { name: "twitter", type: "string" },
              { name: "discord", type: "string" },
              { name: "website", type: "string" },
              { name: "farcaster", type: "string" }, // no launch_metadata column for this one — read but not persisted
            ],
          },
        ],
      },
    ],
  },
] as const;

export async function backfillMissingLogos() {
  for (const cfg of chains) {
    const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
    if (!chainRow) continue;

    const firstRead = await supabase
      .from("launches")
      .select("id, token_address, cto_at, launch_metadata (logo_url, description, website_url, twitter_url, telegram_url, discord_url)")
      .eq("chain_id", chainRow.id);
    let launches: any[] | null = firstRead.data;
    let launchesError: { code?: string } | null = firstRead.error;
    // 42703 = undefined_column: the CTO migration has not been applied yet, so
    // there cannot be a taken-over project. Rerun without cto_at and treat every
    // row as non-CTO rather than skipping the whole chain.
    if (launchesError?.code === "42703") {
      ({ data: launches, error: launchesError } = await supabase
        .from("launches")
        .select("id, token_address, launch_metadata (logo_url, description, website_url, twitter_url, telegram_url, discord_url)")
        .eq("chain_id", chainRow.id));
    }
    if (launchesError) {
      console.error(`[${cfg.slug}] backfillMissingLogos: launches select error:`, launchesError);
      continue;
    }
    if (!launches || launches.length === 0) continue;

    // launch_metadata is a left join here — a launch with no row at all
    // comes back with launch_metadata: null, same "needs backfill" case as
    // a row that exists but has logo_url: null.
    //
    // A community-takeover project is skipped even if its logo is missing: its
    // displayed description and links are the community's, and the on-chain
    // TokenInfo this job would copy them from is the original owner's. Healing
    // one would put the rugger's text back over the takeover's.
    const broken = launches.filter((l) => !(l as any).cto_at && !(l as any).launch_metadata?.logo_url);
    if (broken.length === 0) continue;

    const client = createPublicClient({ transport: rpcTransport(cfg.rpcUrl, cfg.chainId) });

    for (const launch of broken) {
      let info;
      try {
        info = await client.readContract({
          address: getAddress(launch.token_address) as `0x${string}`,
          abi: launchTokenGetInfoAbi,
          functionName: "getTokenInfo",
        });
      } catch (err) {
        console.error(`[${cfg.slug}] backfillMissingLogos: getTokenInfo failed for ${launch.token_address}:`, err);
        continue;
      }

      const tokenAddress = getAddress(launch.token_address);
      const embedded = (launch as any).launch_metadata;
      const existing = (Array.isArray(embedded) ? embedded[0] ?? null : embedded) as Partial<Record<FillableColumn, string | null>> | null;
      if (!existing) {
        // No row at all: insert one, unless another writer got there first (then that row stands untouched).
        const { error } = await supabase.from("launch_metadata").upsert(
          { chain_id: chainRow.id, token_address: tokenAddress, ...onChainColumns(info) },
          { onConflict: "chain_id,token_address", ignoreDuplicates: true },
        );
        if (error) console.error(`[${cfg.slug}] backfillMissingLogos: launch_metadata insert error for ${launch.token_address}:`, error);
        else console.log(`[${cfg.slug}] backfillMissingLogos: created metadata row for ${launch.token_address}`);
        continue;
      }
      // A row exists without a logo (a token launched with none leaves nothing to set): set only the columns that are still null. Each update repeats the null test in
      // its WHERE clause, so a save that lands between the read above and this write still wins.
      const patch = fillPatch(existing, info);
      for (const [col, value] of Object.entries(patch)) {
        const { error } = await supabase
          .from("launch_metadata")
          .update({ [col]: value })
          .eq("chain_id", chainRow.id)
          .eq("token_address", tokenAddress)
          .is(col, null);
        if (error) console.error(`[${cfg.slug}] backfillMissingLogos: launch_metadata update (${col}) error for ${launch.token_address}:`, error);
      }
      if (patch.logo_url) console.log(`[${cfg.slug}] backfillMissingLogos: healed logo for ${launch.token_address}`);
    }
  }
}
