// frontend/app/api/music-rwa/agreement/sign/route.ts
// Records the artist's EIP-712 signature over ArtistCommitment after the
// client signs it via wagmi's signTypedDataAsync — the actual verification
// that matters happens on-chain in MusicCampaignFactory.createCampaign
// (Phase 3.6), this route just persists it for the UI/audit trail and
// blocks changes once the agreement has been used to deploy a campaign.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyTypedData } from "viem";
import { getChainConfigByChainId } from "@/config/chains";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { chainId, wallet, agreementId, signature, timestamp } = body;

  if (!chainId || !wallet || !agreementId || !signature || !timestamp) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }
  // The signature is over this EXACT timestamp value (part of the typed
  // message) — reject anything stale rather than trusting the client's
  // claim indefinitely, but there's no "regenerate a fresh one server-side"
  // fallback: verifyTypedData below needs the identical value that was
  // actually signed, not a new one.
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 5 * 60) {
    return NextResponse.json({ error: "Signature expired" }, { status: 400 });
  }

  const chainConfig = getChainConfigByChainId(Number(chainId));
  if (!chainConfig?.musicCampaignFactoryAddress) {
    return NextResponse.json({ error: "Music RWA factory not configured on this chain" }, { status: 500 });
  }

  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chainConfig.slug).single();
  if (!chainRow) return NextResponse.json({ error: "Chain not found in database" }, { status: 500 });

  const { data: agreement } = await supabaseAdmin
    .from("artist_agreements")
    .select("id, artist_wallet, campaign_name, revenue_share_bps, document_hash, used_onchain")
    .eq("id", agreementId)
    .eq("chain_id", chainRow.id)
    .maybeSingle();
  if (!agreement || agreement.artist_wallet.toLowerCase() !== (wallet as string).toLowerCase()) {
    return NextResponse.json({ error: "Agreement not found for this wallet" }, { status: 404 });
  }
  if (agreement.used_onchain) {
    return NextResponse.json({ error: "This agreement has already been used to deploy a campaign" }, { status: 409 });
  }

  // Must match MusicCampaignFactory.sol's ArtistCommitment struct exactly
  // (Phase 3.6) — verified here purely so the UI can show "signed" state
  // immediately; the contract re-verifies this same signature itself at
  // createCampaign time regardless, since that's the real enforcement point.
  let recovered: boolean;
  try {
    recovered = await verifyTypedData({
      address: wallet as `0x${string}`,
      domain: {
        name: "HoodXchange Music RWA",
        version: "1",
        chainId: chainConfig.chainId,
        verifyingContract: chainConfig.musicCampaignFactoryAddress,
      },
      types: {
        ArtistCommitment: [
          { name: "artist", type: "address" },
          { name: "name", type: "string" },
          { name: "revenueShareBps", type: "uint16" },
          { name: "documentHash", type: "bytes32" },
          { name: "timestamp", type: "uint256" },
        ],
      },
      primaryType: "ArtistCommitment",
      message: {
        artist: wallet,
        name: agreement.campaign_name,
        revenueShareBps: agreement.revenue_share_bps,
        documentHash: agreement.document_hash,
        timestamp: BigInt(timestamp),
      },
      signature,
    });
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  if (!recovered) {
    return NextResponse.json({ error: "Signature does not match the agreement terms" }, { status: 403 });
  }

  const { error } = await supabaseAdmin
    .from("artist_agreements")
    .update({ signature, commitment_timestamp: Number(timestamp), signed_at: new Date().toISOString() })
    .eq("id", agreementId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
