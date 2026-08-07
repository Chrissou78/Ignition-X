// frontend/app/api/admin/kyc/document/route.ts
// Returns a short-lived signed URL for one KYC document — admin never gets
// a public link, the bucket itself stays fully private.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyAdmin } from "@/lib/adminAuth";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const BUCKET = "kyc-documents";
const SIGNED_URL_TTL_SECONDS = 300; // 5 minutes — long enough to view, short enough not to leak a durable link

export async function POST(req: NextRequest) {
  const { wallet, signature, timestamp, documentId } = await req.json();
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!documentId) return NextResponse.json({ error: "Missing documentId" }, { status: 400 });

  const { data: doc } = await supabaseAdmin.from("kyc_documents").select("storage_path").eq("id", documentId).maybeSingle();
  if (!doc) return NextResponse.json({ error: "Document not found" }, { status: 404 });

  const { data, error } = await supabaseAdmin.storage.from(BUCKET).createSignedUrl(doc.storage_path, SIGNED_URL_TTL_SECONDS);
  if (error || !data) return NextResponse.json({ error: "Failed to sign URL" }, { status: 500 });

  return NextResponse.json({ url: data.signedUrl });
}
