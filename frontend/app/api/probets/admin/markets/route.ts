// Creating markets.
//
// A market is only as settleable as its outcomes' resolvers, so this route
// builds those for you where it can. Asking an operator to hand-type
// {"side":"home"} is asking for the typo that leaves a market unsettleable
// with real money in it.
//
// Game markets close at kickoff, always — not at an operator-chosen time. A
// market still taking bets after the first snap is a market where somebody
// already knows something.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { verifyAdmin } from "@/lib/adminAuth";
import { adminListFilter } from "@/lib/v2/listing";
import { probetsDb } from "@/lib/probets/db";
import { MarketKind } from "@/lib/probets/types";
import { bettingClosesAt } from "@/lib/probets/rules";

const KINDS = new Set<MarketKind>([
  "moneyline",
  "first_score",
  "total_touchdowns",
  "token_bonds",
  "next_bond",
  "custom",
]);

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const kind = body?.kind as MarketKind;
  if (!KINDS.has(kind)) return NextResponse.json({ error: "Unknown market kind" }, { status: 400 });

  // --- Game markets: the fixture supplies the question, the outcomes and
  // the closing time, so none of the three can be got wrong by hand. -------
  if (kind === "moneyline" || kind === "first_score" || kind === "total_touchdowns") {
    const eventRowId = Number(body?.eventRowId);
    if (!Number.isFinite(eventRowId)) {
      return NextResponse.json({ error: "Pick a fixture" }, { status: 400 });
    }

    const { data: event, error: eventError } = await probetsDb
      .from("probets_events")
      .select("id, name, home_team, away_team, starts_at, completed")
      .eq("id", eventRowId)
      .maybeSingle();
    if (eventError) return NextResponse.json({ error: eventError.message }, { status: 500 });
    if (!event) return NextResponse.json({ error: "Fixture not found" }, { status: 404 });
    if (event.completed) {
      return NextResponse.json({ error: "That game has already finished." }, { status: 400 });
    }

    // Half an hour before kickoff, not at it — see rules.ts. Not adjustable
    // by the operator on purpose: the argument for a later close is always
    // "more volume", and the cost is always paid by whoever bet earlier.
    const closesAtDate = bettingClosesAt(event.starts_at);
    if (closesAtDate.getTime() <= Date.now()) {
      return NextResponse.json(
        { error: "Betting on that fixture would already be closed (it kicks off within 30 minutes)." },
        { status: 400 }
      );
    }
    const closesAt = closesAtDate.toISOString();
    let question: string;
    let outcomes: { label: string; resolver: any; sort_order: number }[];

    if (kind === "moneyline") {
      question = `${event.away_team} at ${event.home_team} — who wins?`;
      outcomes = [
        { label: event.away_team, resolver: { side: "away" }, sort_order: 0 },
        { label: event.home_team, resolver: { side: "home" }, sort_order: 1 },
      ];
    } else if (kind === "first_score") {
      question = `${event.away_team} at ${event.home_team} — who scores first?`;
      // No resolver: the scoreboard feed does not carry this, so it is settled
      // by an operator. Leaving resolver null is what marks that.
      outcomes = [
        { label: event.away_team, resolver: null, sort_order: 0 },
        { label: event.home_team, resolver: null, sort_order: 1 },
      ];
    } else {
      const line = Number(body?.line);
      if (!Number.isFinite(line)) return NextResponse.json({ error: "Set a touchdown line" }, { status: 400 });
      question = `${event.away_team} at ${event.home_team} — more or fewer than ${line} touchdowns?`;
      outcomes = [
        { label: `Over ${line}`, resolver: null, sort_order: 0 },
        { label: `Under ${line}`, resolver: null, sort_order: 1 },
      ];
    }

    return insertMarket({
      event_row_id: event.id,
      kind,
      question,
      subject: kind === "total_touchdowns" ? { line: Number(body?.line) } : null,
      closes_at: closesAt,
      created_by: wallet,
    }, outcomes);
  }

  // --- Platform markets --------------------------------------------------
  const closesAt = String(body?.closesAt ?? "");
  if (!closesAt || Number.isNaN(new Date(closesAt).getTime())) {
    return NextResponse.json({ error: "Set a closing time" }, { status: 400 });
  }
  if (new Date(closesAt).getTime() <= Date.now()) {
    return NextResponse.json({ error: "Closing time is already in the past." }, { status: 400 });
  }

  if (kind === "token_bonds") {
    const token = String(body?.token ?? "");
    if (!isAddress(token)) return NextResponse.json({ error: "Invalid token address" }, { status: 400 });

    // With V2 off a V2 token is not "launched here" yet (adminListFilter, lib/v2/listing.ts).
    const { data: launch } = await adminListFilter(
      probetsDb
        .from("launches")
        .select("symbol, name, graduated")
        .ilike("token_address", token),
    ).maybeSingle();
    if (!launch) return NextResponse.json({ error: "That token wasn't launched here." }, { status: 400 });
    if (launch.graduated) {
      return NextResponse.json({ error: `${launch.symbol} has already bonded — there's nothing left to ask.` }, { status: 400 });
    }

    return insertMarket(
      {
        kind,
        question: `Will $${launch.symbol} bond before ${new Date(closesAt).toUTCString()}?`,
        subject: { token: token.toLowerCase(), symbol: launch.symbol, resolveBy: closesAt },
        closes_at: closesAt,
        created_by: wallet,
      },
      [
        { label: "Yes", resolver: { bonds: true }, sort_order: 0 },
        { label: "No", resolver: { bonds: false }, sort_order: 1 },
      ]
    );
  }

  if (kind === "next_bond") {
    const tokens: string[] = Array.isArray(body?.tokens) ? body.tokens : [];
    if (tokens.length < 2) return NextResponse.json({ error: "List at least two tokens" }, { status: 400 });
    if (tokens.some((t) => !isAddress(t))) return NextResponse.json({ error: "Invalid token address" }, { status: 400 });

    // `in` would be case-sensitive, and launches.token_address stores the
    // checksummed (mixed-case) form — a pasted lowercase address would
    // silently match nothing. ilike per token is the case-insensitive
    // equivalent.
    const { data: launches } = await adminListFilter(
      probetsDb
        .from("launches")
        .select("token_address, symbol, graduated")
        .or(tokens.map((t) => `token_address.ilike.${t}`).join(",")),
    );

    const found = new Map((launches ?? []).map((l: any) => [l.token_address.toLowerCase(), l]));
    const missing = tokens.filter((t) => !found.has(t.toLowerCase()));
    if (missing.length) {
      return NextResponse.json({ error: `Not launched here: ${missing.join(", ")}` }, { status: 400 });
    }

    // A token that has already bonded cannot be the NEXT one to bond, and
    // listing it would be quoting odds on a settled fact.
    const already = (launches ?? []).filter((l: any) => l.graduated).map((l: any) => l.symbol);
    if (already.length) {
      return NextResponse.json({ error: `Already bonded: ${already.join(", ")}` }, { status: 400 });
    }

    const outcomes = tokens.map((t, i) => ({
      label: `$${found.get(t.toLowerCase())!.symbol}`,
      resolver: { token: t.toLowerCase() },
      sort_order: i,
    }));

    return insertMarket(
      {
        kind,
        question: `Which of these bonds first?`,
        subject: { resolveBy: closesAt },
        closes_at: closesAt,
        created_by: wallet,
      },
      outcomes
    );
  }

  // custom
  const question = String(body?.question ?? "").trim();
  const labels: string[] = Array.isArray(body?.outcomes) ? body.outcomes : [];
  if (!question) return NextResponse.json({ error: "Write the question" }, { status: 400 });
  if (labels.length < 2) return NextResponse.json({ error: "A market needs at least two outcomes" }, { status: 400 });

  return insertMarket(
    { kind: "custom", question, subject: null, closes_at: closesAt, created_by: wallet },
    labels.map((label, i) => ({ label: String(label), resolver: null, sort_order: i }))
  );
}

async function insertMarket(
  market: Record<string, unknown>,
  outcomes: { label: string; resolver: any; sort_order: number }[]
) {
  const { data, error } = await probetsDb.from("probets_markets").insert(market).select("id").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const { error: outcomeError } = await probetsDb
    .from("probets_outcomes")
    .insert(outcomes.map((o) => ({ ...o, market_id: data.id })));

  if (outcomeError) {
    // A market with no outcomes can never be bet on or settled, so it is
    // removed rather than left as a stub someone has to notice.
    await probetsDb.from("probets_markets").delete().eq("id", data.id);
    return NextResponse.json({ error: outcomeError.message }, { status: 500 });
  }

  return NextResponse.json({ marketId: data.id });
}
