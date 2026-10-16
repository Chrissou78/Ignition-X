// frontend/app/api/save-metadata/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createPublicClient, http, isAddress, getAddress } from "viem";
import { getChainConfigByChainId, toViemChain, serverRpcUrl } from "@/config/chains";
import { verifyWalletSignature } from "@/lib/verifyWalletSignature";
import { launchTokenAbi } from "@/config/abis";
import { isSafeUrl } from "@/lib/url-safety";
import { SOCIAL_PLATFORMS, CUSTOM_SOCIAL_PLATFORM } from "@/lib/socialPlatforms";
import { CUSTOM_SOCIAL_ICON_IDS } from "@/components/icons/CustomSocialIcons";
import { verifyAdmin } from "@/lib/adminAuth";
import { buildMetadataSignPayload } from "@/lib/launchMetadata";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const MAX_TEXT_LEN = 2000;
const MAX_URL_LEN = 500;
const MAX_EXTRA_SOCIALS = 20;
const MAX_CUSTOM_LABEL_LEN = 30;
const VALID_PLATFORM_IDS = new Set<string>(SOCIAL_PLATFORMS.map((p) => p.id));
const VALID_CUSTOM_ICON_IDS = new Set<string>(CUSTOM_SOCIAL_ICON_IDS);

// Route-specific wrapper: these URL fields are optional, so undefined/null
// is valid (field simply not set). Anything else must pass the strict
// isSafeUrl check from the shared lib. Also enforces this route's own
// (shorter) max length on top of the shared lib's generic cap.
function isSafeOptionalUrl(url: unknown): boolean {
  if (url === undefined || url === null) return true;
  if (typeof url === "string" && url.length > MAX_URL_LEN) return false;
  return isSafeUrl(url);
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { chainId, tokenAddress, signature, timestamp, adminWallet, adminSignature, adminTimestamp } = body;

  if (!chainId || !tokenAddress || !isAddress(tokenAddress)) {
    return NextResponse.json({ error: "Invalid chainId/tokenAddress" }, { status: 400 });
  }

  const chainConfig = getChainConfigByChainId(Number(chainId));
  if (!chainConfig) {
    return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  }

  // `chainId` here is the EVM chain id (e.g. 4663) — launch_metadata.chain_id
  // is a FK to chains.id, the table's own internal row id (e.g. 2), a
  // DIFFERENT number. This route always used the raw EVM chainId directly
  // in the upsert below, which would violate that FK constraint on every
  // call — it just never actually got called from anywhere in the UI until
  // EditMetadataPanel, so the bug sat dormant. Every other caller of this
  // pattern elsewhere in the app (e.g. /api/launch-metadata/sync)
  // resolves this same way before ever touching launch_metadata.
  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chainConfig.slug).single();
  if (!chainRow) {
    return NextResponse.json({ error: "Chain not found in database" }, { status: 500 });
  }
  const dbChainId = chainRow.id;

  const publicClient = createPublicClient({
    chain: toViemChain(chainConfig),
    // serverRpcUrl, not chainConfig.rpcUrl: honours RPC_URL_<CHAIN> so this
    // read is not competing with the indexer for the public endpoint's budget.
    transport: http(serverRpcUrl(chainConfig)),
  });

  // Lecture on-chain du vrai deployer via getTokenInfo() — le seul getter
  // exposé par LaunchToken. deployer est un champ du tuple retourné, pas
  // une fonction séparée. Fiable depuis que LaunchFactory force
  // info.deployer = msg.sender (fix M2) ; on ne fait plus jamais confiance
  // à un champ envoyé par le client.
  let onChainDeployer: `0x${string}`;
  try {
    const tokenInfo = await publicClient.readContract({
      address: tokenAddress as `0x${string}`,
      abi: launchTokenAbi,
      functionName: "getTokenInfo",
    });
    onChainDeployer = tokenInfo.deployer;
  } catch (err: any) {
    // Distinguishes "this token does not exist" from "we could not ask".
    //
    // This used to answer "Token not found on-chain" for BOTH, which is a lie
    // in the second case and an expensive one: a save failing because the
    // server cannot reach the RPC looks identical to a save failing because
    // the token is not real, so the first thing anyone investigates is the
    // token — which is the one thing that is fine. Cost an hour of looking at
    // the wrong launch.
    //
    // A revert means the contract answered and has no getTokenInfo, so it is
    // genuinely not one of ours. Anything else is a transport failure.
    const detail: string = err?.shortMessage ?? err?.message ?? String(err);
    const reverted = /revert|execution reverted|returned no data|ContractFunctionZeroData/i.test(detail);
    if (reverted) {
      return NextResponse.json({ error: "Token not found on-chain" }, { status: 404 });
    }
    // The slug, not the RPC URL: the URL can carry an API key.
    console.error("[save-metadata] getTokenInfo failed for", tokenAddress, "on", chainConfig.slug, detail);
    return NextResponse.json(
      { error: `Could not reach the chain to verify this token. ${detail}` },
      { status: 502 }
    );
  }

  // Two independent ways to prove you're allowed to edit this token's
  // metadata: the on-chain deployer's own signature (self-service, the
  // original path), OR an ADMIN_WALLETS signature via the same admin-access
  // pattern used everywhere else in /admin (lib/adminAuth.ts) — added so an
  // admin can fix a launch's metadata even when the original deployer
  // wallet is unreachable/inactive, without needing their cooperation.
  let authorized = false;
  if (adminWallet && adminSignature && adminTimestamp) {
    authorized = await verifyAdmin(adminWallet, adminSignature, adminTimestamp);
    if (!authorized) {
      return NextResponse.json({ error: "Invalid admin signature" }, { status: 403 });
    }
  } else {
    // After a community takeover the on-chain deployer must not be able to
    // edit the project: the deployer is exactly the person the takeover
    // protects holders from, and would otherwise overwrite the community's
    // links at will. Only the admin path (above) may still change it. The
    // check sits before the signature work so a refused request costs nothing.
    const { data: ctoRow, error: ctoError } = await supabaseAdmin
      .from("launches")
      .select("cto_at")
      .eq("chain_id", dbChainId)
      .ilike("token_address", tokenAddress)
      .maybeSingle();
    // 42703 = the cto_at column does not exist yet (migration not applied), in
    // which case no takeover can have been recorded. Any other failure to read
    // is not allowed to quietly skip the guard.
    if (ctoError && ctoError.code !== "42703") {
      return NextResponse.json({ error: "Could not verify the project's ownership status" }, { status: 500 });
    }
    if (ctoRow?.cto_at) {
      return NextResponse.json({ error: "This project was taken over by its community" }, { status: 403 });
    }
    if (!signature || typeof signature !== "string") {
      return NextResponse.json({ error: "Missing signature" }, { status: 400 });
    }
    // Fenêtre de validité de 5 minutes pour éviter le replay d'une signature capturée.
    if (!timestamp || Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000) {
      return NextResponse.json({ error: "Signature expired" }, { status: 400 });
    }
    const message = buildMetadataSignPayload(chainId, tokenAddress, Number(timestamp));
    // Ordinary wallets are checked locally; a smart-contract deployer (Safe, account abstraction) is judged by the
    // chain (ERC-1271 / ERC-6492) under a global call budget. See lib/verifyWalletSignature.ts.
    const result = await verifyWalletSignature({ chain: chainConfig, address: onChainDeployer, message, signature });
    if (result === "busy") return NextResponse.json({ error: "Busy, try again in a moment" }, { status: 429 });
    if (result === "unavailable") return NextResponse.json({ error: "Could not check the signature, try again" }, { status: 503 });
    if (result === "invalid") {
      return NextResponse.json({ error: "Signer is not the token deployer" }, { status: 403 });
    }
    authorized = true;
  }

  if (!authorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const description = typeof body.description === "string" ? body.description.slice(0, MAX_TEXT_LEN) : null;
  const urls = {
    logoUrl: body.logoUrl,
    bannerUrl: body.bannerUrl,
    websiteUrl: body.websiteUrl,
    twitterUrl: body.twitterUrl,
    telegramUrl: body.telegramUrl,
    discordUrl: body.discordUrl,
  };

  for (const [key, value] of Object.entries(urls)) {
    if (!isSafeOptionalUrl(value)) {
      return NextResponse.json({ error: `Invalid or unsafe URL for ${key}` }, { status: 400 });
    }
  }

  // extra_socials lands in a free-form JSONB column, so it gets the same
  // isSafeUrl treatment as the fixed slots plus a platform-id whitelist —
  // otherwise it'd be an unvalidated sink for arbitrary javascript: URLs
  // that the token page then renders as real links.
  const rawExtraSocials = Array.isArray(body.extraSocials) ? body.extraSocials : [];
  if (rawExtraSocials.length > MAX_EXTRA_SOCIALS) {
    return NextResponse.json({ error: "Too many extra social links" }, { status: 400 });
  }
  const extraSocials: { platform: string; url: string; label?: string; icon?: string }[] = [];
  for (const entry of rawExtraSocials) {
    const platform = entry?.platform;
    const url = entry?.url;
    const isCustom = platform === CUSTOM_SOCIAL_PLATFORM;
    if (typeof platform !== "string" || (!isCustom && !VALID_PLATFORM_IDS.has(platform))) {
      return NextResponse.json({ error: `Unknown social platform: ${platform}` }, { status: 400 });
    }
    if (typeof url !== "string" || url.length > MAX_URL_LEN || !isSafeUrl(url)) {
      return NextResponse.json({ error: `Invalid or unsafe URL for ${platform}` }, { status: 400 });
    }
    if (isCustom) {
      const label = entry?.label;
      if (typeof label !== "string" || label.trim().length === 0 || label.length > MAX_CUSTOM_LABEL_LEN) {
        return NextResponse.json({ error: "Custom social links need a label (max 30 chars)" }, { status: 400 });
      }
      const icon = typeof entry?.icon === "string" && VALID_CUSTOM_ICON_IDS.has(entry.icon) ? entry.icon : "link";
      extraSocials.push({ platform, url, label: label.trim(), icon });
    } else {
      extraSocials.push({ platform, url });
    }
  }

  const { error } = await supabaseAdmin
    .from("launch_metadata")
    .upsert(
      {
        chain_id: dbChainId,
        // Must match launches.token_address exactly (case-sensitive FK) —
        // that column stores the checksummed address (via viem's
        // getAddress() in the indexer), so lowercasing — or trusting
        // whatever case the client sent — silently violated the FK
        // constraint on every metadata update.
        token_address: getAddress(tokenAddress),
        description,
        logo_url: urls.logoUrl || null,
        banner_url: urls.bannerUrl || null,
        website_url: urls.websiteUrl || null,
        twitter_url: urls.twitterUrl || null,
        telegram_url: urls.telegramUrl || null,
        discord_url: urls.discordUrl || null,
        extra_socials: extraSocials,
      },
      { onConflict: "chain_id,token_address" }
    );

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
