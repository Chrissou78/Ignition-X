// Close a bond market the moment its answer is public on-chain.
//
// "Will it bond" is answered when the token graduates, not at the deadline.
// Leaving the market open past that moment would let anyone watching the
// chain back the known answer, so it closes as soon as the indexer records a
// qualifying graduation, and every bet placed after the graduation is
// refunded (close_probets_market_early). The 80% check and settlement then
// follow the normal path: closeAndVoid, then settleMarkets.
import type { SupabaseClient } from "@supabase/supabase-js";

export async function closeGraduatedBondMarkets(
  db: SupabaseClient,
  _now: number
): Promise<{ closed: number; refunded: number; problems: string[] }> {
  const problems: string[] = [];
  let closed = 0;
  let refunded = 0;

  const { data: markets, error } = await db
    .from("probets_markets")
    .select("id, kind, subject, closes_at, created_at, probets_outcomes ( resolver )")
    .eq("status", "open")
    .in("kind", ["token_bonds", "next_bond"]);
  if (error) return { closed, refunded, problems: [`Bond early close: ${error.message}`] };

  for (const m of (markets ?? []) as any[]) {
    const deadline = Date.parse(String(m.subject?.resolveBy ?? m.closes_at));
    const opened = Date.parse(m.created_at);
    const tokens: string[] = (
      m.kind === "token_bonds"
        ? [String(m.subject?.token ?? "")]
        : (m.probets_outcomes ?? []).map((o: any) => String(o.resolver?.token ?? ""))
    ).filter(Boolean);
    if (!tokens.length) continue;

    let first: number | null = null;
    let lookupFailed = false;
    for (const token of tokens) {
      const { data: launch, error: launchError } = await db
        .from("launches")
        .select("graduated, graduated_at")
        .ilike("token_address", token)
        .maybeSingle();
      if (launchError) {
        problems.push(`Bond early close, market ${m.id}: launch lookup for ${token}: ${launchError.message}`);
        lookupFailed = true;
        break;
      }
      if (!launch?.graduated || !launch.graduated_at) continue;
      const at = Date.parse(launch.graduated_at);
      if (!Number.isFinite(at)) continue;
      // "Which bonds next" counts only graduations after the question was asked.
      if (m.kind === "next_bond" && at <= opened) continue;
      if (first === null || at < first) first = at;
    }
    // A graduation after the deadline does not answer the question early; the
    // market closes at its deadline and resolves "no" on the normal path.
    if (lookupFailed || first === null || first > deadline) continue;

    const { data, error: closeError } = await db.rpc("close_probets_market_early", {
      p_market_id: m.id,
      p_cutoff: new Date(first).toISOString(),
    });
    if (closeError) {
      problems.push(`Bond early close, market ${m.id}: ${closeError.message}`);
      continue;
    }
    closed += 1;
    refunded += Number(data ?? 0);
  }
  return { closed, refunded, problems };
}
