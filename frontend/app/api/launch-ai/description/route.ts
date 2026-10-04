import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";
import { generateText } from "@/lib/aiText";

const MAX_DESCRIPTION_LEN = 500;

function buildPrompt(name: string, ticker: string, narrative: string): string {
  return `Write a compelling, concise project description for a crypto token launch page.

Name: ${name}
Ticker: ${ticker}
Project narrative: "${narrative}"

The description should be 2-4 sentences, engaging, no hype-spam clichés like "to the moon" or excessive emoji, and should make the project's actual idea clear. Respond with ONLY the description text, no quotes, no preamble, no markdown.`;
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { draftId, creatorWallet } = body ?? {};

  if (!draftId || !creatorWallet || !isAddress(creatorWallet)) {
    return NextResponse.json({ error: "Missing/invalid draftId or creatorWallet" }, { status: 400 });
  }

  const draft = await getOwnedDraft(Number(draftId), creatorWallet);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.status !== "draft") {
    return NextResponse.json({ error: "This project has already been launched" }, { status: 409 });
  }
  if (!draft.chosen_name || !draft.chosen_ticker) {
    return NextResponse.json({ error: "Pick a name and ticker before generating a description" }, { status: 409 });
  }

  let description: string;
  try {
    const raw = await generateText(buildPrompt(draft.chosen_name, draft.chosen_ticker, draft.narrative), 512);
    description = raw.trim().replace(/^"|"$/g, "").slice(0, MAX_DESCRIPTION_LEN);
    if (!description) throw new Error("Empty description");
  } catch (err: any) {
    console.error("[launch-ai/description] generation failed:", err);
    return NextResponse.json({ error: "Description generation failed — please try again." }, { status: 502 });
  }

  await updateDraft(draft.id, { description });
  return NextResponse.json({ description });
}
