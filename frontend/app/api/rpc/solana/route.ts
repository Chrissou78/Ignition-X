// Same-origin proxy for Solana JSON-RPC, so the paid RPC's key (SOLANA_RPC_URL, server-only) never reaches the browser.
// It forwards only the methods a wallet connection and LI.FI's Solana flow use, only for requests from this site's
// own pages, in small bodies, with a per-IP rate limit, so it cannot be used as a free general-purpose RPC.
import { NextRequest, NextResponse } from "next/server";
import { declaredBodyTooLarge } from "@/lib/clientIp";

export const dynamic = "force-dynamic";

const UPSTREAM = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";

const ALLOWED_METHODS = new Set([
  "getAccountInfo", "getBalance", "getBlockHeight", "getEpochInfo", "getFeeForMessage", "getGenesisHash",
  "getLatestBlockhash", "getMinimumBalanceForRentExemption", "getMultipleAccounts", "getRecentPrioritizationFees",
  "getSignatureStatuses", "getSlot", "getTokenAccountBalance", "getTokenAccountsByOwner", "getTransaction",
  "getVersion", "isBlockhashValid", "sendTransaction", "simulateTransaction",
]);

const MAX_BODY_BYTES = 64 * 1024;
const MAX_BATCH = 20;
const TIMEOUT_MS = 15_000;

// Per-IP fixed window. In-memory: one Next process serves the site (pm2 "ignitionx"), so this is the whole picture.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 120;
const hits = new Map<string, { start: number; count: number }>();

function rateLimited(ip: string, now: number): boolean {
  const h = hits.get(ip);
  if (!h || now - h.start >= WINDOW_MS) {
    hits.set(ip, { start: now, count: 1 });
    if (hits.size > 10_000) for (const [k, v] of hits) if (now - v.start >= WINDOW_MS) hits.delete(k);
    return false;
  }
  h.count += 1;
  return h.count > MAX_PER_WINDOW;
}

/** True for this site's own pages: ignition-x.com, its subdomains, and local development. */
function allowedOrigin(origin: string | null): boolean {
  if (!origin) return false;
  try {
    const { protocol, hostname } = new URL(origin);
    if (hostname === "localhost" || hostname === "127.0.0.1") return true;
    return protocol === "https:" && (hostname === "ignition-x.com" || hostname.endsWith(".ignition-x.com"));
  } catch {
    return false;
  }
}

function rpcError(id: unknown, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code: -32601, message } };
}

export async function POST(req: NextRequest) {
  if (!allowedOrigin(req.headers.get("origin"))) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (rateLimited(ip, Date.now())) return NextResponse.json({ error: "rate limited" }, { status: 429 });

  // A declared size over the limit is refused before the body is read at all; the length check after reading still
  // covers a missing or understated header (chunked uploads).
  if (declaredBodyTooLarge(req, MAX_BODY_BYTES)) return NextResponse.json({ error: "body too large" }, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return NextResponse.json({ error: "body too large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json(rpcError(null, "invalid JSON"), { status: 400 });
  }

  const calls = Array.isArray(body) ? body : [body];
  if (calls.length === 0 || calls.length > MAX_BATCH) return NextResponse.json(rpcError(null, "batch size"), { status: 400 });
  for (const c of calls) {
    const method = (c as { method?: unknown })?.method;
    if (typeof method !== "string" || !ALLOWED_METHODS.has(method)) {
      return NextResponse.json(rpcError((c as { id?: unknown })?.id, `method not allowed: ${String(method)}`), { status: 400 });
    }
  }

  try {
    const upstream = await fetch(UPSTREAM, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: text,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    return new NextResponse(await upstream.text(), {
      status: upstream.status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch {
    return NextResponse.json(rpcError(null, "upstream unavailable"), { status: 502 });
  }
}
