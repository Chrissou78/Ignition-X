// Settle or void a market by hand.
//
// This is the escape hatch for the kinds the scoreboard can't answer (first
// to score, touchdown totals, custom questions) and for anything the
// automatic pass gets stuck on. It pays real money out, so it records who
// pressed it and what they said the result came from — a settlement nobody
// can trace back to a source is one nobody can dispute.
import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/adminAuth";
import { settleProbetsMarket } from "@/lib/probets/settle";
import { probetsDb } from "@/lib/probets/db";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, marketId, winningOutcomeId, source } = body ?? {};

  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!Number.isFinite(Number(marketId))) {
    return NextResponse.json({ error: "Missing marketId" }, { status: 400 });
  }

  const voiding = winningOutcomeId === null || winningOutcomeId === undefined;

  if (!voiding) {
    // The outcome has to belong to the market. Settling market A on market
    // B's outcome would pay nobody and mark the market resolved.
    const { data: outcome } = await probetsDb
      .from("probets_outcomes")
      .select("id")
      .eq("id", Number(winningOutcomeId))
      .eq("market_id", Number(marketId))
      .maybeSingle();
    if (!outcome) {
      return NextResponse.json({ error: "That outcome isn't in this market." }, { status: 400 });
    }
  }

  const note = String(source ?? "").trim();
  if (!voiding && !note) {
    return NextResponse.json(
      { error: "Say where the result came from — it's the record if this is ever queried." },
      { status: 400 }
    );
  }

  const result = await settleProbetsMarket(
    probetsDb,
    Number(marketId),
    voiding ? null : Number(winningOutcomeId),
    `manual:${wallet}${note ? ` — ${note}` : " — voided"}`
  );

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json(result);
}
