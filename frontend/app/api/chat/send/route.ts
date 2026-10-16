// Posts a token-page chat message on behalf of a wallet that has proven it controls that wallet.
//
// Why this exists: public.chat_messages used to accept inserts straight from the browser with the public key, with a
// sender_address the browser picked, so anyone could post as any wallet (a token's creator, an admin). The table no
// longer takes public inserts (see indexer/migrations/2026-10-16-metadata-chat-inserts.sql, section 2); this route
// writes the row with the service role and sets sender_address from the wallet that SIGNED, never from the request.
//
// The wallet signs one "session" message (lib/chatSession.ts) valid for up to 7 days. Verification uses viem's
// lib/verifyWalletSignature.ts: ordinary wallets are checked locally for free, and only smart-contract wallets (ERC-1271
// / ERC-6492) reach the chain, under a global budget. A verified session is remembered in memory until it expires so
// a message does not cost an RPC call.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isAddress, getAddress } from "viem";
import { getChainConfig, type ChainUiConfig } from "@/config/chains";
import { buildChatSessionMessage, CHAT_SESSION_MAX_MS } from "@/lib/chatSession";
import { verifyWalletSignature } from "@/lib/verifyWalletSignature";
import { clientRateLimitKey, declaredBodyTooLarge } from "@/lib/clientIp";

export const dynamic = "force-dynamic";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const MAX_MESSAGE_LEN = 500;
// A smart-contract wallet's ERC-6492 signature can run to a few KB of hex.
const MAX_SIGNATURE_LEN = 8 * 1024;
const MAX_BODY_BYTES = 16 * 1024;
// The client signs "now + 7 days"; its clock may run ahead of the server's by a few minutes.
const EXPIRES_CLOCK_SKEW_MS = 10 * 60 * 1000;

// In-memory limits: one Next process serves the site (pm2), so this is the whole picture. Same fixed-window shape as
// /api/rpc/solana.
const WINDOW_MS = 60_000;
const MAX_PER_IP_PER_WINDOW = 120;
const MAX_PER_WALLET_PER_WINDOW = 30;
const MIN_WALLET_GAP_MS = 2_000;
const MAX_TRACKED = 10_000;

const ipHits = new Map<string, { start: number; count: number }>();
const walletHits = new Map<string, { start: number; count: number; last: number }>();

function ipLimited(ip: string, now: number): boolean {
  const h = ipHits.get(ip);
  if (!h || now - h.start >= WINDOW_MS) {
    ipHits.set(ip, { start: now, count: 1 });
    if (ipHits.size > MAX_TRACKED) for (const [k, v] of ipHits) if (now - v.start >= WINDOW_MS) ipHits.delete(k);
    return false;
  }
  h.count += 1;
  return h.count > MAX_PER_IP_PER_WINDOW;
}

/** Returns why this wallet may not post right now, or null (and counts the message) when it may. */
function walletLimited(wallet: string, now: number): string | null {
  const h = walletHits.get(wallet);
  if (!h || now - h.start >= WINDOW_MS) {
    // A new window keeps the last post time, so the 2 s gap holds across the window boundary.
    const last = h?.last ?? 0;
    if (now - last < MIN_WALLET_GAP_MS) return "One message every 2 seconds";
    walletHits.set(wallet, { start: now, count: 1, last: now });
    if (walletHits.size > MAX_TRACKED) for (const [k, v] of walletHits) if (now - v.start >= WINDOW_MS) walletHits.delete(k);
    return null;
  }
  if (now - h.last < MIN_WALLET_GAP_MS) return "One message every 2 seconds";
  if (h.count >= MAX_PER_WALLET_PER_WINDOW) return "Too many messages, wait a minute";
  h.count += 1;
  h.last = now;
  return null;
}

// Verified sessions, keyed by chain + wallet + expiry + signature, kept until the session itself expires.
const verifiedSessions = new Map<string, number>();

function sessionCacheHit(key: string, now: number): boolean {
  const expires = verifiedSessions.get(key);
  if (expires === undefined) return false;
  if (expires <= now) {
    verifiedSessions.delete(key);
    return false;
  }
  return true;
}

function sessionCacheStore(key: string, expires: number, now: number) {
  if (verifiedSessions.size >= MAX_TRACKED) {
    for (const [k, e] of verifiedSessions) if (e <= now) verifiedSessions.delete(k);
    // Still full of live sessions: drop the oldest-inserted one.
    if (verifiedSessions.size >= MAX_TRACKED) {
      const oldest = verifiedSessions.keys().next().value;
      if (oldest !== undefined) verifiedSessions.delete(oldest);
    }
  }
  verifiedSessions.set(key, expires);
}

// chat_messages.chain_id (and launches.chain_id) is chains.id, the table's own row id, not the EVM chain id. The
// mapping never changes, so each id is resolved once.
const chainByRowId = new Map<number, ChainUiConfig>();

async function chainForRowId(rowId: number): Promise<ChainUiConfig | null | "error"> {
  const cached = chainByRowId.get(rowId);
  if (cached) return cached;
  const { data, error } = await supabaseAdmin.from("chains").select("slug").eq("id", rowId).maybeSingle();
  if (error) return "error";
  const config = data ? getChainConfig(data.slug) : undefined;
  if (!config) return null;
  chainByRowId.set(rowId, config);
  return config;
}

export async function POST(req: NextRequest) {
  const now = Date.now();
  if (ipLimited(clientRateLimitKey(req), now)) return NextResponse.json({ error: "Rate limited" }, { status: 429 });

  // Cheap checks first: nothing below touches the chain until the request is well formed and names a real launch.
  if (declaredBodyTooLarge(req, MAX_BODY_BYTES)) return NextResponse.json({ error: "Body too large" }, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return NextResponse.json({ error: "Body too large" }, { status: 413 });
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const chainId = Number(body?.chainId);
  const tokenAddress = body?.tokenAddress;
  const wallet = body?.wallet;
  const session = body?.session;
  if (!Number.isInteger(chainId) || chainId <= 0 || typeof tokenAddress !== "string" || !isAddress(tokenAddress)) {
    return NextResponse.json({ error: "Invalid chainId/tokenAddress" }, { status: 400 });
  }
  if (typeof wallet !== "string" || !isAddress(wallet)) {
    return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  }
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (message.length < 1 || message.length > MAX_MESSAGE_LEN) {
    return NextResponse.json({ error: `Message must be 1 to ${MAX_MESSAGE_LEN} characters` }, { status: 400 });
  }
  const expires = session?.expires;
  const signature = session?.signature;
  if (typeof expires !== "number" || !Number.isSafeInteger(expires) || typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature) || signature.length > MAX_SIGNATURE_LEN) {
    return NextResponse.json({ error: "Invalid session" }, { status: 400 });
  }
  if (expires <= now) return NextResponse.json({ error: "Session expired, sign again" }, { status: 401 });
  if (expires > now + CHAT_SESSION_MAX_MS + EXPIRES_CLOCK_SKEW_MS) {
    return NextResponse.json({ error: "Session expiry is too far ahead" }, { status: 400 });
  }

  const chainConfig = await chainForRowId(chainId);
  if (chainConfig === "error") return NextResponse.json({ error: "Could not read the chain" }, { status: 500 });
  if (!chainConfig) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  // Only real launches have a chat: stops rows piling up on random addresses, and means signature work is only ever
  // spent on a request that names a launch.
  const { data: launch, error: launchError } = await supabaseAdmin
    .from("launches")
    .select("token_address")
    .eq("chain_id", chainId)
    .ilike("token_address", tokenAddress)
    .maybeSingle();
  if (launchError) return NextResponse.json({ error: "Could not read the launch" }, { status: 500 });
  if (!launch) return NextResponse.json({ error: "Unknown token" }, { status: 404 });

  // Who signed: the session proves control of `wallet`; the row is written with this address and no other.
  const sender = getAddress(wallet);
  const cacheKey = `${chainId}:${sender.toLowerCase()}:${expires}:${signature.toLowerCase()}`;
  if (!sessionCacheHit(cacheKey, now)) {
    const result = await verifyWalletSignature({
      chain: chainConfig,
      address: sender,
      message: buildChatSessionMessage(sender, expires),
      signature,
    });
    if (result === "busy") return NextResponse.json({ error: "Busy, try again in a moment" }, { status: 429 });
    if (result === "unavailable") return NextResponse.json({ error: "Could not check the signature, try again" }, { status: 503 });
    if (result !== "valid") return NextResponse.json({ error: "Invalid session signature" }, { status: 401 });
    sessionCacheStore(cacheKey, expires, now);
  }

  // Counted per verified wallet only, so nobody can use a victim's address to lock them out with bad signatures.
  const limited = walletLimited(sender.toLowerCase(), now);
  if (limited) return NextResponse.json({ error: limited }, { status: 429 });

  const { error } = await supabaseAdmin.from("chat_messages").insert({
    chain_id: chainId,
    token_address: tokenAddress.toLowerCase(),
    sender_address: sender,
    message,
  });
  if (error) {
    console.error("[chat/send] insert failed:", error.message);
    return NextResponse.json({ error: "Could not post the message" }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
