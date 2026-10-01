// Telegram alerts, each sent once per key.
//
// The key is recorded in probets_alerts before the message goes out, so a
// condition that lasts for hours alerts once instead of every minute. Unset
// PROBETS_ALERT_CHAT_ID means alerts are logged only — never sent somewhere
// by default.
import type { SupabaseClient } from "@supabase/supabase-js";

const UNIQUE_VIOLATION = "23505";

export async function alertOnce(db: SupabaseClient, key: string, message: string): Promise<void> {
  const { error } = await db.from("probets_alerts").insert({ key, message });
  if (error) {
    if (error.code !== UNIQUE_VIOLATION) console.error(`[probets] alert bookkeeping failed: ${error.message}`);
    return;
  }

  console.warn(`[probets] ALERT ${message}`);
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.PROBETS_ALERT_CHAT_ID;
  if (!token || !chatId) return;

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true }),
    });
    if (!res.ok) console.error(`[probets] Telegram returned ${res.status}`);
  } catch (err: any) {
    console.error(`[probets] Telegram unreachable: ${err?.message}`);
  }
}
