// frontend/app/api/kyc/submit/route.ts
// Creates/updates a kyc_applications row. Called TWICE per submission by
// design: once at the start (before any document upload, so /api/kyc/upload
// has an applicationId to attach documents to) and once again after all
// documents are uploaded, this time flipping status out of "draft" — see
// the `finalize` flag below.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyMessage } from "viem";
import { getChainConfigByChainId } from "@/config/chains";
import { encryptField } from "@/lib/kycEncryption";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const LEVEL_INVESTOR = 1;
const LEVEL_ARTIST = 2;

// Investor tier only — high-confidence OCR can auto-approve without a human
// in the loop. Artist tier always goes to manual review: it gates campaign
// creation (real money, a binding legal commitment on the other side), so
// the extra day of review latency is a deliberate trade for assurance.
const AUTO_APPROVE_MIN_CONFIDENCE = 80;

function buildSignPayload(timestamp: number) {
  return `HoodXchange KYC submission\ntimestamp:${timestamp}`;
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const {
    chainId,
    wallet,
    signature,
    timestamp,
    level,
    firstName,
    lastName,
    dateOfBirth,
    countryCode,
    email,
    ocrConfidence,
    applicationId, // present on the second (finalize) call
    finalize,
  } = body;

  if (!chainId || !wallet || !signature || !timestamp) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }
  if (Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000) {
    return NextResponse.json({ error: "Signature expired" }, { status: 400 });
  }

  const chainConfig = getChainConfigByChainId(Number(chainId));
  if (!chainConfig) {
    return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  }

  let recovered: boolean;
  try {
    recovered = await verifyMessage({
      address: wallet as `0x${string}`,
      message: buildSignPayload(Number(timestamp)),
      signature: signature as `0x${string}`,
    });
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  if (!recovered) {
    return NextResponse.json({ error: "Signature does not match wallet" }, { status: 403 });
  }

  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chainConfig.slug).single();
  if (!chainRow) {
    return NextResponse.json({ error: "Chain not found in database" }, { status: 500 });
  }

  if (finalize) {
    if (!applicationId) {
      return NextResponse.json({ error: "Missing applicationId" }, { status: 400 });
    }
    const { data: existing } = await supabaseAdmin
      .from("kyc_applications")
      .select("id, wallet_address, level")
      .eq("id", applicationId)
      .maybeSingle();
    if (!existing || existing.wallet_address.toLowerCase() !== (wallet as string).toLowerCase()) {
      return NextResponse.json({ error: "Application not found for this wallet" }, { status: 404 });
    }

    const confidence = Number(ocrConfidence) || 0;
    const autoApproved = existing.level === LEVEL_INVESTOR && confidence >= AUTO_APPROVE_MIN_CONFIDENCE;

    const { error } = await supabaseAdmin
      .from("kyc_applications")
      .update({
        status: autoApproved ? "approved" : "pending",
        auto_approved: autoApproved,
        ocr_confidence: confidence,
        updated_at: new Date().toISOString(),
      })
      .eq("id", applicationId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ applicationId, status: autoApproved ? "approved" : "pending", autoApproved });
  }

  // First call — validate the requested level and personal info, create
  // (or reuse, via upsert) the draft row so document uploads have somewhere
  // to attach to.
  if (level !== LEVEL_INVESTOR && level !== LEVEL_ARTIST) {
    return NextResponse.json({ error: "Invalid level" }, { status: 400 });
  }
  if (!firstName || !lastName || !dateOfBirth || !countryCode) {
    return NextResponse.json({ error: "Missing personal info" }, { status: 400 });
  }

  const { data: row, error } = await supabaseAdmin
    .from("kyc_applications")
    .upsert(
      {
        chain_id: chainRow.id,
        wallet_address: wallet,
        level,
        status: "pending",
        first_name_encrypted: encryptField(String(firstName)),
        last_name_encrypted: encryptField(String(lastName)),
        date_of_birth_encrypted: encryptField(String(dateOfBirth)),
        email_encrypted: email ? encryptField(String(email)) : null,
        country_code: Number(countryCode),
        wallet_signature: signature,
        wallet_signature_timestamp: Number(timestamp),
      },
      { onConflict: "chain_id,wallet_address,level" }
    )
    .select("id")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ applicationId: row.id });
}
