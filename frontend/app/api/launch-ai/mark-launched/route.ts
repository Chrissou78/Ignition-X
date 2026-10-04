import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";

// Narrow, dedicated route for the one post-launch transition — deliberately
// NOT part of the generic PATCH /draft route, which can't touch status/
// launched_token_address at all (see its PATCHABLE_FIELDS comment).
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { draftId, creatorWallet, tokenAddress } = body ?? {};

  if (!draftId || !creatorWallet || !isAddress(creatorWallet) || !tokenAddress || !isAddress(tokenAddress)) {
    return NextResponse.json({ error: "Missing/invalid draftId, creatorWallet, or tokenAddress" }, { status: 400 });
  }

  const draft = await getOwnedDraft(Number(draftId), creatorWallet);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.status === "launched") return NextResponse.json({ draft });

  const updated = await updateDraft(draft.id, { status: "launched", launched_token_address: tokenAddress });
  return NextResponse.json({ draft: updated });
}
