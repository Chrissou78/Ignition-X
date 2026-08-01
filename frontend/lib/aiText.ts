// Thin wrapper around Anthropic's SDK — used by every Launch Wizard text
// generation route (name/ticker/description). Server-only: ANTHROPIC_API_KEY
// must never reach the client, so this is only ever imported from
// app/api/launch-ai/*/route.ts files.
import Anthropic from "@anthropic-ai/sdk";

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

export async function generateText(prompt: string, maxTokens = 1024): Promise<string> {
  const anthropic = getClient();
  const message = await anthropic.messages.create({
    model: "claude-sonnet-5",
    max_tokens: maxTokens,
    messages: [{ role: "user", content: prompt }],
  });
  const block = message.content.find((b) => b.type === "text");
  if (!block || block.type !== "text") throw new Error("No text in AI response");
  return block.text;
}

// Claude reliably wraps JSON in prose or a fenced code block even when
// asked for "JSON only" — this strips a ```json fence if present and takes
// the first {...}/[...] span, rather than trusting response.trim() to
// already be bare JSON.
export function extractJson<T>(raw: string): T {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.search(/[[{]/);
  const end = Math.max(candidate.lastIndexOf("]"), candidate.lastIndexOf("}"));
  if (start === -1 || end === -1) throw new Error("No JSON found in AI response");
  return JSON.parse(candidate.slice(start, end + 1)) as T;
}
