// Copies a launched token's ON-CHAIN metadata into public.launch_metadata.
//
// Why this exists: the create flows used to insert the row straight from the browser with the public key, so anyone
// watching new launches could insert first with a phishing website or description, and the creator's own insert then
// failed. The browser no longer writes that table at all. This route does the first write instead, from what the
// chain says (TokenInfo, which only the creator could set at launch), with the service role.
//
// It is open to anyone, which is safe because of two rules: the data comes from the chain, never from the request,
// and it only ever INSERTS when no row exists (ON CONFLICT DO NOTHING), so it can never overwrite what the creator
// later saved with a signature through /api/save-metadata.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createPublicClient, http, isAddress, getAddress } from "viem";
import { getChainConfigByChainId, toViemChain, serverRpcUrl } from "@/config/chains";
import { launchTokenAbi } from "@/config/abis";
import { isSafeUrl } from "@/lib/url-safety";
import { clientRateLimitKey, declaredBodyTooLarge } from "@/lib/clientIp";

export const dynamic = "force-dynamic";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const MAX_TEXT_LEN = 2000;
const MAX_BODY_BYTES = 2 * 1024;

// Per-IP fixed window, same shape as /api/rpc/solana. In-memory: one Next process serves the site. The create flow
// polls every 3 s for up to 90 s (about 20 a minute), so the limit leaves room for that plus a retry or two.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 40;
const hits = new Map<string, { start: number; count: number }>();

function rateLimited(ip: string, now: number): boolean {
  const h = hits.get(ip);
  if (!h || now - h.start >= WINDOW_MS) {
    hits.set(ip, { start: now, count: 1 });
    if (hits.size > 10_000) for (const [k, v] of hits) if (now - v.start >= WINDOW_MS) hits.delete(k);
    return false;
  }
  h.count += 1;
  return h.count > MAX_PER_WINDOW;
}

// A link read from the chain is stored only if it is an https URL; the creator could have typed anything at launch
// (a bare @handle, a javascript: URL) and the token page renders these as real links.
const safeUrlOrNull = (v: string | undefined): string | null => (v && isSafeUrl(v) && v.length <= 500 ? v : null);

export async function POST(req: NextRequest) {
  if (rateLimited(clientRateLimitKey(req), Date.now())) return NextResponse.json({ error: "rate limited" }, { status: 429 });

  if (declaredBodyTooLarge(req, MAX_BODY_BYTES)) return NextResponse.json({ error: "body too large" }, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return NextResponse.json({ error: "body too large" }, { status: 413 });
  let body: { chainId?: unknown; tokenAddress?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const chainId = Number(body?.chainId);
  const tokenAddress = body?.tokenAddress;
  if (!Number.isInteger(chainId) || chainId <= 0 || typeof tokenAddress !== "string" || !isAddress(tokenAddress)) {
    return NextResponse.json({ error: "Invalid chainId/tokenAddress" }, { status: 400 });
  }
  const chainConfig = getChainConfigByChainId(chainId);
  if (!chainConfig) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  // chainId is the EVM chain id; launch_metadata.chain_id is a FK to chains.id, a different number.
  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chainConfig.slug).single();
  if (!chainRow) return NextResponse.json({ error: "Chain not found in database" }, { status: 500 });
  const dbChainId = chainRow.id;

  // The row must reference a launch the indexer has recorded (FK), and a launch only the chain knows yet is not an
  // error: the indexer lags 10 to 30 s behind a new token, so the create flow asks again.
  let launch: { token_address: string; cto_at?: string | null } | null = null;
  {
    const first = await supabaseAdmin
      .from("launches")
      .select("token_address, cto_at")
      .eq("chain_id", dbChainId)
      .ilike("token_address", tokenAddress)
      .maybeSingle();
    if (first.error?.code === "42703") {
      // cto_at does not exist yet (migration not applied): no takeover can have been recorded.
      const second = await supabaseAdmin
        .from("launches")
        .select("token_address")
        .eq("chain_id", dbChainId)
        .ilike("token_address", tokenAddress)
        .maybeSingle();
      if (second.error) return NextResponse.json({ error: "Could not read the launch" }, { status: 500 });
      launch = second.data;
    } else if (first.error) {
      return NextResponse.json({ error: "Could not read the launch" }, { status: 500 });
    } else {
      launch = first.data;
    }
  }
  if (!launch) return NextResponse.json({ pending: true }, { status: 202 });

  // A community takeover replaced the project's text and links; the on-chain TokenInfo is the original owner's and
  // must not be copied back over them (the indexer's backfill skips these for the same reason).
  if (launch.cto_at) return NextResponse.json({ ok: true, inserted: false });

  const publicClient = createPublicClient({ chain: toViemChain(chainConfig), transport: http(serverRpcUrl(chainConfig)) });
  let info;
  try {
    info = await publicClient.readContract({
      address: tokenAddress as `0x${string}`,
      abi: launchTokenAbi,
      functionName: "getTokenInfo",
    });
  } catch (err: any) {
    const detail: string = err?.shortMessage ?? err?.message ?? String(err);
    // A launches row exists, so this IS one of our tokens: an empty answer ("returned no data") is an RPC node that
    // has not caught up with the deployment yet, not proof the token is foreign. Ask again later.
    if (/returned no data|ContractFunctionZeroData/i.test(detail)) {
      return NextResponse.json({ pending: true }, { status: 202 });
    }
    // An explicit revert: the contract answered and has no getTokenInfo. Anything else: we could not ask.
    if (/revert|execution reverted/i.test(detail)) {
      return NextResponse.json({ error: "Token not found on-chain" }, { status: 404 });
    }
    // The slug, not the RPC URL: the URL can carry an API key.
    console.error("[launch-metadata/sync] getTokenInfo failed for", tokenAddress, "on", chainConfig.slug, detail);
    return NextResponse.json({ error: "Could not reach the chain to read this token" }, { status: 502 });
  }

  // ignoreDuplicates makes this INSERT ... ON CONFLICT (chain_id, token_address) DO NOTHING: an existing row, the
  // creator's signed edits included, is never touched. The returned rows are only the ones actually inserted.
  const { data: inserted, error } = await supabaseAdmin
    .from("launch_metadata")
    .upsert(
      {
        chain_id: dbChainId,
        // Exactly as launches stores it (the FK is case-sensitive).
        token_address: launch.token_address,
        description: info.description.trim().slice(0, MAX_TEXT_LEN) || null,
        logo_url: safeUrlOrNull(info.logo),
        website_url: safeUrlOrNull(info.socials.website),
        twitter_url: safeUrlOrNull(info.socials.twitter),
        telegram_url: safeUrlOrNull(info.socials.telegram),
        discord_url: safeUrlOrNull(info.socials.discord),
        extra_socials: [],
      },
      { onConflict: "chain_id,token_address", ignoreDuplicates: true },
    )
    .select("token_address");
  if (error) {
    console.error("[launch-metadata/sync] upsert failed for", getAddress(tokenAddress), error.message);
    return NextResponse.json({ error: "Could not save the metadata" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, inserted: (inserted?.length ?? 0) > 0 });
}
