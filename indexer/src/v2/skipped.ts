// The durable record of a block range the live indexer gave up on for V2 (guardV2Pass in ingest.ts), so
// V1 could keep indexing. A console line rotates away with the pm2 logs; a row in
// public.indexer_skipped_ranges (migrations/2026-10-09-v2-launches.sql) stays until scripts/backfill-v2.ts
// heals the range and marks it, and an operator alert goes out through the Telegram path the PROBETS
// worker already uses (TELEGRAM_BOT_TOKEN + PROBETS_ALERT_CHAT_ID; unset means logged only). Nothing here
// may throw into the indexer: recording a skip must never be what stops V1.

import { inspect } from "node:util";

/** The slice of a Supabase client these helpers use; the tests pass a recording fake. */
export type SkipDb = { from: (table: string) => any };

export type SkippedRange = { fromBlock: bigint; toBlock: bigint; error: unknown };

const TABLE = "indexer_skipped_ranges";
const MAX_ERROR_TEXT = 2000;

export function errorText(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : typeof err === "string" ? err : inspect(err, { depth: 3 });
  return text.length > MAX_ERROR_TEXT ? `${text.slice(0, MAX_ERROR_TEXT)}…` : text;
}

/** The command that heals a skipped range; the give-up log, the alert and the backfill all name it. */
export function healCommand(fromBlock: bigint, toBlock: bigint): string {
  return `V2_ENABLED=true BACKFILL_FROM_BLOCK=${fromBlock} BACKFILL_TO_BLOCK=${toBlock} npm run backfill:v2 -- --apply`;
}

/** Inserts the skipped range. A failure is logged, never thrown. */
export async function recordSkippedRange(db: SkipDb, chainDbId: number, component: string, skip: SkippedRange): Promise<boolean> {
  try {
    const { error } = await db.from(TABLE).insert({
      chain_id: chainDbId,
      from_block: skip.fromBlock.toString(),
      to_block: skip.toBlock.toString(),
      component,
      error: errorText(skip.error),
    });
    if (error) {
      console.error(`[${component}] could not record skipped blocks ${skip.fromBlock}–${skip.toBlock} in ${TABLE}:`, error);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[${component}] could not record skipped blocks ${skip.fromBlock}–${skip.toBlock} in ${TABLE}:`, err);
    return false;
  }
}

/** Sends `text` to the operator chat if one is configured. A failure is logged, never thrown. */
export async function alertOperator(
  text: string,
  env: Record<string, string | undefined> = process.env,
  post: typeof fetch = fetch,
): Promise<boolean> {
  const token = env.TELEGRAM_BOT_TOKEN;
  const chatId = env.PROBETS_ALERT_CHAT_ID;
  if (!token || !chatId) return false;
  try {
    const res = await post(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    if (!res.ok) console.error(`[v2] operator alert: Telegram returned ${res.status}`);
    return res.ok;
  } catch (err: any) {
    console.error(`[v2] operator alert: Telegram unreachable: ${err?.message}`);
    return false;
  }
}

/** guardV2Pass's give-up hook for the live indexer: the row, then the alert. Never throws. */
export async function reportSkippedV2Range(
  db: SkipDb,
  slug: string,
  chainDbId: number,
  skip: SkippedRange,
  env: Record<string, string | undefined> = process.env,
  post: typeof fetch = fetch,
): Promise<void> {
  await recordSkippedRange(db, chainDbId, "v2", skip);
  await alertOperator(
    `Ignition X indexer [${slug}]: V2 gave up on blocks ${skip.fromBlock}–${skip.toBlock} after its failures persisted; ` +
      `V1 kept indexing and V2 rows for the range may be missing. Heal: ${healCommand(skip.fromBlock, skip.toBlock)}\n` +
      `Error: ${errorText(skip.error).slice(0, 500)}`,
    env,
    post,
  );
}

/**
 * Marks every unhealed V2 skipped range of the chain that lies wholly inside [fromBlock, toBlock] as
 * healed. Called by scripts/backfill-v2.ts after a successful --apply over that range. Returns how many
 * rows it marked, or null if the update failed (logged).
 */
export async function healSkippedRanges(db: SkipDb, chainDbId: number, fromBlock: bigint, toBlock: bigint, at: Date = new Date()): Promise<number | null> {
  const { data, error } = await db
    .from(TABLE)
    .update({ healed_at: at.toISOString() })
    .eq("chain_id", chainDbId)
    .eq("component", "v2")
    .is("healed_at", null)
    .gte("from_block", fromBlock.toString())
    .lte("to_block", toBlock.toString())
    .select("id");
  if (error) {
    console.error(`[v2] could not mark skipped ranges in ${fromBlock}–${toBlock} as healed:`, error);
    return null;
  }
  return (data ?? []).length;
}
