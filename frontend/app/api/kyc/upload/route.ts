// frontend/app/api/kyc/upload/route.ts
// Uploads one KYC document (ID front/back, selfie, liveness frame, proof of
// address) to a private Supabase Storage bucket — Qwilon's equivalent route
// uploads to Google Drive; this swaps that for Supabase Storage since this
// repo already runs on Supabase and it needs no separate OAuth setup. Only
// the storage path (not the file) lives in the kyc_documents row, mirroring
// upload-media/route.ts's "detect real magic bytes, don't trust the
// client's declared type" hardening.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyMessage } from "viem";
import { fileTypeFromBuffer } from "@/lib/file-type-lite";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const BUCKET = "kyc-documents";
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_BYTES = 8 * 1024 * 1024; // ID photos run larger than the token-launchpad's 5MB logo/banner cap

const VALID_DOCUMENT_TYPES = new Set(["id_front", "id_back", "selfie", "liveness_frame", "proof_of_address"]);

export async function POST(req: NextRequest) {
  const formData = await req.formData();
  const file = (formData as unknown as { get(key: string): File | string | null }).get("file");
  const applicationId = formData.get("applicationId");
  const documentType = formData.get("documentType");
  const wallet = formData.get("wallet");
  const signature = formData.get("signature");
  const timestamp = formData.get("timestamp");

  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }
  if (typeof applicationId !== "string" || !applicationId) {
    return NextResponse.json({ error: "Missing applicationId" }, { status: 400 });
  }
  if (typeof documentType !== "string" || !VALID_DOCUMENT_TYPES.has(documentType)) {
    return NextResponse.json({ error: "Invalid documentType" }, { status: 400 });
  }
  if (typeof wallet !== "string" || typeof signature !== "string" || typeof timestamp !== "string") {
    return NextResponse.json({ error: "Missing wallet signature" }, { status: 400 });
  }
  if (Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000) {
    return NextResponse.json({ error: "Signature expired" }, { status: 400 });
  }

  // Re-verifies the SAME wallet-ownership signature the client already
  // produced once for /api/kyc/submit — one signature covers the whole
  // submission batch (docs + form data), re-checked per upload so a
  // document can't be attached to someone else's application by replaying
  // a stolen applicationId alone.
  const message = `HoodXchange KYC document upload\napplicationId:${applicationId}\ntimestamp:${timestamp}`;
  let recovered: boolean;
  try {
    recovered = await verifyMessage({ address: wallet as `0x${string}`, message, signature: signature as `0x${string}` });
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  if (!recovered) {
    return NextResponse.json({ error: "Signature does not match wallet" }, { status: 403 });
  }

  const { data: application } = await supabaseAdmin
    .from("kyc_applications")
    .select("id, wallet_address")
    .eq("id", applicationId)
    .maybeSingle();
  if (!application || application.wallet_address.toLowerCase() !== (wallet as string).toLowerCase()) {
    return NextResponse.json({ error: "Application not found for this wallet" }, { status: 404 });
  }

  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "File too large (max 8MB)" }, { status: 400 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const detected = await fileTypeFromBuffer(buffer);
  if (!detected || !ALLOWED_MIME.has(detected.mime)) {
    return NextResponse.json({ error: "File content does not match an allowed image type" }, { status: 400 });
  }

  const storagePath = `${applicationId}/${documentType}-${Date.now()}.${detected.ext}`;
  const { error: uploadError } = await supabaseAdmin.storage
    .from(BUCKET)
    .upload(storagePath, buffer, { contentType: detected.mime, upsert: false });
  if (uploadError) {
    console.error("KYC document upload failed:", uploadError);
    return NextResponse.json({ error: "Storage upload failed" }, { status: 502 });
  }

  const { data: docRow, error: insertError } = await supabaseAdmin
    .from("kyc_documents")
    .insert({
      application_id: Number(applicationId),
      document_type: documentType,
      storage_path: storagePath,
      file_size: file.size,
      mime_type: detected.mime,
    })
    .select("id")
    .single();
  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  return NextResponse.json({ documentId: docRow.id });
}
