import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";
import { generateImage } from "@/lib/aiImage";
import { pinBufferToIpfs } from "@/lib/pinata";

function buildPrompt(name: string, ticker: string, narrative: string, instructions?: string): string {
  const base = `Design a clean, modern, professional crypto token logo icon for a project called "${name}" (ticker: ${ticker}). Project concept: "${narrative}". The logo must be a simple, bold, iconic mark that reads well at small sizes (like a coin/app icon) — square composition, centered subject, no text/letters in the image, solid or simple gradient background, no photorealistic style.`;
  // Pollinations is text-to-image only — there's no reference-image/editing
  // API to iterate on the exact previous image, so user feedback ("make it
  // blue", "add a background") is folded into the prompt for a fresh
  // regeneration rather than a true edit of the prior result.
  if (!instructions?.trim()) return base;
  return `${base} Additional requested changes from the user: ${instructions.trim()}.`;
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { draftId, creatorWallet, instructions } = body ?? {};

  if (!draftId || !creatorWallet || !isAddress(creatorWallet)) {
    return NextResponse.json({ error: "Missing/invalid draftId or creatorWallet" }, { status: 400 });
  }

  const draft = await getOwnedDraft(Number(draftId), creatorWallet);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.status !== "draft") {
    return NextResponse.json({ error: "This project has already been launched" }, { status: 409 });
  }
  if (!draft.chosen_name || !draft.chosen_ticker) {
    return NextResponse.json({ error: "Pick a name and ticker before generating a logo" }, { status: 409 });
  }

  let url: string;
  try {
    const buffer = await generateImage(
      buildPrompt(draft.chosen_name, draft.chosen_ticker, draft.narrative, typeof instructions === "string" ? instructions : undefined),
      { width: 768, height: 768 }
    );
    const pinned = await pinBufferToIpfs(buffer, `${draft.slug}-logo.jpg`, "image/jpeg");
    url = pinned.url;
  } catch (err: any) {
    console.error("[launch-ai/logo] generation failed:", err);
    return NextResponse.json({ error: "Logo generation failed — please try again." }, { status: 502 });
  }

  await updateDraft(draft.id, { logo_url: url });
  return NextResponse.json({ logoUrl: url });
}
