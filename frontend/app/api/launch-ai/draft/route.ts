import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { createDraft, getOwnedDraft, updateDraft, type ProjectDraft } from "@/lib/projectDrafts";
import { verifyAdmin } from "@/lib/adminAuth";

const MAX_NARRATIVE_LEN = 2000;

// Launch Wizard is admin-only for the moment (explicit product decision,
// not permanent) — gated here rather than only in the UI, since this route
// is the single entry point that creates a new draft; every other
// launch-ai route only ever operates on a draft that already exists, so
// blocking creation here blocks the whole flow for non-admins regardless
// of whether the client-side check is bypassed.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainSlug, creatorWallet, narrative, adminWallet, adminSignature, adminTimestamp } = body ?? {};

  if (!(await verifyAdmin(adminWallet, adminSignature, adminTimestamp))) {
    return NextResponse.json({ error: "Launch Wizard is admin-only for now" }, { status: 403 });
  }

  if (!chainSlug || typeof chainSlug !== "string") {
    return NextResponse.json({ error: "Missing/invalid chainSlug" }, { status: 400 });
  }
  if (!creatorWallet || !isAddress(creatorWallet)) {
    return NextResponse.json({ error: "Missing/invalid creatorWallet" }, { status: 400 });
  }
  if (!narrative || typeof narrative !== "string" || !narrative.trim()) {
    return NextResponse.json({ error: "Missing narrative" }, { status: 400 });
  }
  if (narrative.length > MAX_NARRATIVE_LEN) {
    return NextResponse.json({ error: "Narrative too long" }, { status: 400 });
  }

  let draft;
  try {
    draft = await createDraft({ chainSlug, creatorWallet, narrative: narrative.trim() });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Failed to create draft" }, { status: 400 });
  }
  return NextResponse.json({ draft });
}

export async function GET(req: NextRequest) {
  const id = Number(req.nextUrl.searchParams.get("id"));
  const creatorWallet = req.nextUrl.searchParams.get("creatorWallet");
  if (!id || !creatorWallet || !isAddress(creatorWallet)) {
    return NextResponse.json({ error: "Missing/invalid id or creatorWallet" }, { status: 400 });
  }
  const draft = await getOwnedDraft(id, creatorWallet);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ draft });
}

// Only these fields are safely client-settable here — logo_url/banner_url
// are only ever written by their own generation routes (which enforce the
// banner payment gate), paid_tiers only by the payment-confirmation routes,
// and launched_token_address/status only by the post-launch route. Letting
// this generic PATCH touch any of those would bypass every gate this
// feature actually depends on.
const PATCHABLE_FIELDS = [
  "chosen_name",
  "chosen_ticker",
  "description",
  "website_url",
  "twitter_url",
  "telegram_url",
  "discord_url",
] as const;

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { draftId, creatorWallet, patch } = body ?? {};

  if (!draftId || !creatorWallet || !isAddress(creatorWallet) || !patch || typeof patch !== "object") {
    return NextResponse.json({ error: "Missing/invalid draftId, creatorWallet, or patch" }, { status: 400 });
  }

  const draft = await getOwnedDraft(Number(draftId), creatorWallet);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.status !== "draft") {
    return NextResponse.json({ error: "This project has already been launched" }, { status: 409 });
  }

  const safePatch: Partial<ProjectDraft> = {};
  for (const key of PATCHABLE_FIELDS) {
    if (key in patch) (safePatch as any)[key] = typeof patch[key] === "string" ? patch[key].slice(0, 2000) : null;
  }
  if (Object.keys(safePatch).length === 0) {
    return NextResponse.json({ error: "No patchable fields provided" }, { status: 400 });
  }

  const updated = await updateDraft(draft.id, safePatch);
  return NextResponse.json({ draft: updated });
}
