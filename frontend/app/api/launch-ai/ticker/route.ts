import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";
import { generateText, extractJson } from "@/lib/aiText";

// Matches the same 12-char cap the manual /create form enforces (see
// app/[chain]/create/page.tsx) — the on-chain symbol field has no length
// limit itself, but the UI convention is 12.
const MAX_TICKER_LEN = 12;

function buildPrompt(name: string, narrative: string): string {
  return `You are naming the TICKER (trading symbol) for a crypto token called "${name}", based on this project narrative: "${narrative}"

Generate exactly 5 short ticker options. Rules: uppercase letters only, no spaces, ${MAX_TICKER_LEN} characters or fewer, memorable and related to the name or narrative.

Respond with ONLY a JSON array of exactly 5 strings, nothing else. Example: ["ABC", "XYZ", ...]`;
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
  if (!draft.chosen_name) {
    return NextResponse.json({ error: "Pick a name before generating a ticker" }, { status: 409 });
  }

  let tickers: string[];
  try {
    const raw = await generateText(buildPrompt(draft.chosen_name, draft.narrative));
    tickers = extractJson<string[]>(raw);
    if (!Array.isArray(tickers) || tickers.length === 0 || !tickers.every((t) => typeof t === "string")) {
      throw new Error("Malformed ticker list");
    }
    tickers = tickers
      .map((t) => t.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, MAX_TICKER_LEN))
      .filter(Boolean)
      .slice(0, 5);
  } catch (err: any) {
    console.error("[launch-ai/ticker] generation failed:", err);
    return NextResponse.json({ error: "Ticker generation failed — please try again." }, { status: 502 });
  }

  return NextResponse.json({ tickers });
}
