import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";
import { generateImage } from "@/lib/aiImage";
import { pinBufferToIpfs } from "@/lib/pinata";

function buildPrompt(name: string, ticker: string, narrative: string, instructions?: string, logoNotes?: string): string {
  let prompt = `Design a wide banner/header image (3:1 aspect ratio) for a crypto token project page called "${name}" (ticker: ${ticker}). Project concept: "${narrative}". Bold, modern, professional crypto branding, no text/letters in the image, visually striking as a page header background.`;
  // The banner and logo are generated independently (Pollinations has no
  // reference-image/editing API to literally reuse the logo's pixels), so
  // visual correlation is driven by carrying the logo's color/style notes
  // into the banner's own prompt instead.
  prompt += ` It must visually match the project's existing logo — same color palette and overall character/style.`;
  if (logoNotes?.trim()) prompt += ` The logo's look was described as: ${logoNotes.trim()}.`;
  if (instructions?.trim()) prompt += ` Additional requested changes from the user: ${instructions.trim()}.`;
  return prompt;
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { draftId, creatorWallet, instructions, logoNotes } = body ?? {};

  if (!draftId || !creatorWallet || !isAddress(creatorWallet)) {
    return NextResponse.json({ error: "Missing/invalid draftId or creatorWallet" }, { status: 400 });
  }

  const draft = await getOwnedDraft(Number(draftId), creatorWallet);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.status !== "draft") {
    return NextResponse.json({ error: "This project has already been launched" }, { status: 409 });
  }
  if (!draft.chosen_name || !draft.chosen_ticker) {
    return NextResponse.json({ error: "Pick a name and ticker before generating a banner" }, { status: 409 });
  }
  // The banner is a paid tier — gated server-side against paid_tiers rather
  // than trusting a "paid" flag the client might send, same principle as
  // every payment check in this feature (see confirm-payment/checkout).
  if (!draft.paid_tiers?.banner) {
    return NextResponse.json({ error: "Banner generation requires payment first" }, { status: 402 });
  }

  let url: string;
  try {
    const buffer = await generateImage(
      buildPrompt(
        draft.chosen_name,
        draft.chosen_ticker,
        draft.narrative,
        typeof instructions === "string" ? instructions : undefined,
        typeof logoNotes === "string" ? logoNotes : undefined
      ),
      { width: 1200, height: 400 }
    );
    const pinned = await pinBufferToIpfs(buffer, `${draft.slug}-banner.jpg`, "image/jpeg");
    url = pinned.url;
  } catch (err: any) {
    console.error("[launch-ai/banner] generation failed:", err);
    return NextResponse.json({ error: "Banner generation failed — please try again." }, { status: 502 });
  }

  await updateDraft(draft.id, { banner_url: url });
  return NextResponse.json({ bannerUrl: url });
}
