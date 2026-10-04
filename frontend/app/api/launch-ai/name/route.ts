import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";
import { generateText, extractJson } from "@/lib/aiText";

// First generation is free; after that, up to 2 regenerations are allowed
// (3 total calls) — matches the product spec ("10 choices, possibility to
// relaunch the generator 2 times").
const MAX_REGENERATIONS = 2;

function buildPrompt(narrative: string): string {
  return `You are naming a new crypto token/meme project for a launchpad. Based on this project narrative, generate exactly 10 distinct, catchy, memorable token NAME ideas (not tickers — full names, e.g. "Doge Coin", not "DOGE"). Avoid names that could be trademark-infringing or obviously copy an existing major cryptocurrency.

Project narrative: "${narrative}"

Respond with ONLY a JSON array of exactly 10 strings, nothing else. Example format: ["Name One", "Name Two", ...]`;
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

  const isRegeneration = draft.name_options !== null;
  if (isRegeneration && draft.name_regenerations >= MAX_REGENERATIONS) {
    return NextResponse.json({ error: "No regenerations left" }, { status: 429 });
  }

  let names: string[];
  try {
    const raw = await generateText(buildPrompt(draft.narrative));
    names = extractJson<string[]>(raw);
    if (!Array.isArray(names) || names.length === 0 || !names.every((n) => typeof n === "string")) {
      throw new Error("Malformed name list");
    }
    names = names.slice(0, 10);
  } catch (err: any) {
    console.error("[launch-ai/name] generation failed:", err);
    return NextResponse.json({ error: "Name generation failed — please try again." }, { status: 502 });
  }

  const updated = await updateDraft(draft.id, {
    name_options: names,
    name_regenerations: isRegeneration ? draft.name_regenerations + 1 : draft.name_regenerations,
  });

  return NextResponse.json({
    names,
    regenerationsLeft: MAX_REGENERATIONS - updated.name_regenerations,
  });
}
