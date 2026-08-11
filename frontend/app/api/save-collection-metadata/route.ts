// frontend/app/api/save-collection-metadata/route.ts
// Mirrors app/api/save-metadata/route.ts exactly: dual-auth (on-chain
// deployer signature OR admin signature via verifyAdmin), resolves
// chains.id from slug (never the raw EVM chain id — the FK gotcha this
// codebase has hit before), upserts the off-chain metadata cache.
import { NextRequest, NextResponse } from "next/server";
import { validateExtraSocials } from "@/lib/extraSocialsValidation";
import { createClient } from "@supabase/supabase-js";
import { createPublicClient, http, verifyMessage, isAddress } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { launchNFTAbi } from "@/config/abis";
import { isSafeUrl } from "@/lib/url-safety";
import { verifyAdmin } from "@/lib/adminAuth";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const MAX_URL_LEN = 500;

function isSafeOptionalUrl(url: unknown): boolean {
  if (url === undefined || url === null) return true;
  if (typeof url === "string" && url.length > MAX_URL_LEN) return false;
  return isSafeUrl(url);
}

function buildSignPayload(chainId: number, collectionAddress: string, nonceTimestamp: number) {
  return `HoodXchange NFT collection metadata update\nchainId:${chainId}\ncollection:${collectionAddress.toLowerCase()}\ntimestamp:${nonceTimestamp}`;
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { chainId, collectionAddress, signature, timestamp, adminWallet, adminSignature, adminTimestamp } = body;

  if (!chainId || !collectionAddress || !isAddress(collectionAddress)) {
    return NextResponse.json({ error: "Invalid chainId/collectionAddress" }, { status: 400 });
  }

  const chainConfig = getChainConfigByChainId(Number(chainId));
  if (!chainConfig) {
    return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  }

  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chainConfig.slug).single();
  if (!chainRow) {
    return NextResponse.json({ error: "Chain not found in database" }, { status: 500 });
  }
  const dbChainId = chainRow.id;

  const publicClient = createPublicClient({
    chain: toViemChain(chainConfig),
    transport: http(chainConfig.rpcUrl),
  });

  let onChainDeployer: `0x${string}`;
  try {
    onChainDeployer = (await publicClient.readContract({
      address: collectionAddress as `0x${string}`,
      abi: launchNFTAbi,
      functionName: "deployer",
    })) as `0x${string}`;
  } catch {
    return NextResponse.json({ error: "Collection not found on-chain" }, { status: 404 });
  }

  let authorized = false;
  if (adminWallet && adminSignature && adminTimestamp) {
    authorized = await verifyAdmin(adminWallet, adminSignature, adminTimestamp);
    if (!authorized) {
      return NextResponse.json({ error: "Invalid admin signature" }, { status: 403 });
    }
  } else {
    if (!signature || typeof signature !== "string") {
      return NextResponse.json({ error: "Missing signature" }, { status: 400 });
    }
    if (!timestamp || Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000) {
      return NextResponse.json({ error: "Signature expired" }, { status: 400 });
    }
    const message = buildSignPayload(chainId, collectionAddress, Number(timestamp));
    let recovered: boolean;
    try {
      recovered = await verifyMessage({
        address: onChainDeployer,
        message,
        signature: signature as `0x${string}`,
      });
    } catch {
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }
    if (!recovered) {
      return NextResponse.json({ error: "Signer is not the collection deployer" }, { status: 403 });
    }
    authorized = true;
  }

  if (!authorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const urls = {
    bannerUrl: body.bannerUrl,
    websiteUrl: body.websiteUrl,
    twitterUrl: body.twitterUrl,
    discordUrl: body.discordUrl,
    telegramUrl: body.telegramUrl,
  };
  for (const [key, value] of Object.entries(urls)) {
    if (!isSafeOptionalUrl(value)) {
      return NextResponse.json({ error: `Invalid or unsafe URL for ${key}` }, { status: 400 });
    }
  }

  // Same hardened validation the token route uses — extra_socials is a
  // free-form JSONB column rendered as real links, so it needs the
  // platform whitelist and isSafeUrl check, not just a shape check.
  const extra = validateExtraSocials(body.extraSocials);
  if (!extra.ok) return NextResponse.json({ error: extra.error }, { status: 400 });

  const { error } = await supabaseAdmin.from("nft_collection_metadata").upsert(
    {
      chain_id: dbChainId,
      collection_address: collectionAddress,
      banner_url: urls.bannerUrl || null,
      website_url: urls.websiteUrl || null,
      twitter_url: urls.twitterUrl || null,
      discord_url: urls.discordUrl || null,
      telegram_url: urls.telegramUrl || null,
      extra_socials: extra.value,
    },
    { onConflict: "chain_id,collection_address" }
  );

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
