// frontend/app/api/admin/kyc/applications/route.ts
// Lists KYC applications for admin review — decrypts PII server-side only
// for this admin-gated response, mirroring the dual-auth pattern from
// save-metadata/route.ts but admin-only here (no deployer-equivalent path;
// nobody but an admin should ever see another wallet's decrypted PII).
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyAdmin } from "@/lib/adminAuth";
import { decryptField } from "@/lib/kycEncryption";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function POST(req: NextRequest) {
  const { wallet, signature, timestamp, status } = await req.json();
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  let query = supabaseAdmin
    .from("kyc_applications")
    .select("*, kyc_documents (id, document_type, mime_type, uploaded_at)")
    .order("created_at", { ascending: false });
  if (status && status !== "all") query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const applications = (data ?? []).map((row: any) => ({
    id: row.id,
    walletAddress: row.wallet_address,
    level: row.level,
    status: row.status,
    autoApproved: row.auto_approved,
    ocrConfidence: row.ocr_confidence,
    countryCode: row.country_code,
    rejectionReason: row.rejection_reason,
    onchainRegistered: row.onchain_registered,
    createdAt: row.created_at,
    // Decrypted only in this admin-gated response — never persisted back,
    // never sent to any non-admin route.
    firstName: row.first_name_encrypted ? safeDecrypt(row.first_name_encrypted) : null,
    lastName: row.last_name_encrypted ? safeDecrypt(row.last_name_encrypted) : null,
    dateOfBirth: row.date_of_birth_encrypted ? safeDecrypt(row.date_of_birth_encrypted) : null,
    email: row.email_encrypted ? safeDecrypt(row.email_encrypted) : null,
    documents: row.kyc_documents ?? [],
  }));

  return NextResponse.json({ applications });
}

function safeDecrypt(packed: string): string | null {
  try {
    return decryptField(packed);
  } catch {
    return null;
  }
}
