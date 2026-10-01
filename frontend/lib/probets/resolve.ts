// What a market's result is, from a source that can be re-read.
//
// Moved out of the old sync route so the PROBETS worker and the tests share
// one implementation. Null means "nothing to do yet" — the common answer, and
// the only safe default: a market is never settled on a guess. Hand-settled
// kinds (first_score, total_touchdowns, custom) always return null here.

export type LaunchLookup = (
  token: string
) => Promise<{ graduated: boolean; graduated_at: string | null } | null>;

export interface ResolveInput {
  market: { kind: string; subject: Record<string, unknown> | null; closes_at: string; created_at: string };
  outcomes: { id: number; label: string; resolver: any }[];
  event: { league: string; event_id: string; home_score: number | null; away_score: number | null; completed: boolean } | null;
  now: number;
  findLaunch: LaunchLookup;
}

export interface Resolution {
  /** Null refunds every stake. */
  outcomeId: number | null;
  label: string;
  source: string;
}

export async function resolveMarket(input: ResolveInput): Promise<Resolution | null> {
  const { market, outcomes, event, now, findLaunch } = input;

  switch (market.kind) {
    case "moneyline": {
      if (!event?.completed) return null;
      const home = Number(event.home_score);
      const away = Number(event.away_score);
      if (event.home_score === null || event.away_score === null || !Number.isFinite(home) || !Number.isFinite(away)) {
        return null;
      }
      // A tie is a real football result, and no moneyline outcome is true in
      // one. Refunding is the only defensible answer: nobody was wrong.
      if (home === away) {
        return { outcomeId: null, label: "tie", source: `espn:${event.league}/${event.event_id} ${away}-${home} (tie)` };
      }
      const side = home > away ? "home" : "away";
      const winner = outcomes.find((o) => o.resolver?.side === side);
      if (!winner) return null; // built without resolvers — an operator's job
      return { outcomeId: winner.id, label: winner.label, source: `espn:${event.league}/${event.event_id} ${away}-${home}` };
    }

    case "token_bonds": {
      const token = String(market.subject?.token ?? "");
      if (!token) return null;
      const yes = outcomes.find((o) => o.resolver?.bonds === true);
      const no = outcomes.find((o) => o.resolver?.bonds === false);
      if (!yes || !no) return null;

      const launch = await findLaunch(token);
      if (launch?.graduated) {
        return { outcomeId: yes.id, label: yes.label, source: `launches:${token} graduated ${launch.graduated_at}` };
      }
      // Not bonded, and the window is over: "no" is now a fact, not a wait.
      const deadline = new Date(String(market.subject?.resolveBy ?? market.closes_at));
      if (now > deadline.getTime()) {
        return { outcomeId: no.id, label: no.label, source: `launches:${token} not graduated by ${deadline.toISOString()}` };
      }
      return null;
    }

    case "next_bond": {
      // First of the listed tokens to graduate AFTER the market opened. A token
      // that had already bonded when the question was asked was never a live
      // answer to it.
      const opened = Date.parse(market.created_at);
      let best: { id: number; label: string; at: number; token: string } | null = null;

      for (const o of outcomes) {
        const token = String(o.resolver?.token ?? "");
        if (!token) continue;
        const launch = await findLaunch(token);
        if (!launch?.graduated || !launch.graduated_at) continue;
        const at = Date.parse(launch.graduated_at);
        if (!Number.isFinite(at) || at <= opened) continue;
        if (!best || at < best.at) best = { id: o.id, label: o.label, at, token };
      }

      if (best) {
        return { outcomeId: best.id, label: best.label, source: `launches:${best.token} graduated ${new Date(best.at).toISOString()}` };
      }
      // Nobody bonded and the window closed — no listed answer was right, so
      // every stake goes back rather than being kept for a non-event.
      if (now > Date.parse(String(market.subject?.resolveBy ?? market.closes_at))) {
        return { outcomeId: null, label: "no token bonded", source: "launches: none graduated in window" };
      }
      return null;
    }

    default:
      return null;
  }
}
