// Same-origin backup for a live chain's JSON-RPC, used by the browser only after the chain's public RPC failed
// (app/providers.tsx). The upstream is the server's own RPC_URL_<CHAIN>, whose key never reaches the browser; a chain
// without one has no backup here (the public RPC's limits are shared with the indexer on this machine). Rules and
// budgets: lib/evmRpcProxy.ts.
import { NextRequest, NextResponse } from "next/server";
import { getChainConfigByChainId, serverRpcOverride } from "@/config/chains";
import { clientRateLimitKey, declaredBodyTooLarge } from "@/lib/clientIp";
import { checkEvmRpcBody, createRpcBudget } from "@/lib/evmRpcProxy";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 256 * 1024;
const TIMEOUT_MS = 15_000;
// In-memory: one Next process serves the site (pm2 "ignitionx").
const take = createRpcBudget(240, 3000);

function fromThisSite(origin: string | null): boolean {
  if (!origin) return false;
  try {
    const { protocol, hostname } = new URL(origin);
    if (hostname === "localhost" || hostname === "127.0.0.1") return true;
    return protocol === "https:" && (hostname === "ignition-x.com" || hostname.endsWith(".ignition-x.com"));
  } catch {
    return false;
  }
}

const refuse = (status: number, message: string) =>
  NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32601, message } }, { status });

export async function POST(req: NextRequest, { params }: { params: Promise<{ chainId: string }> }) {
  if (!fromThisSite(req.headers.get("origin"))) return refuse(403, "forbidden");
  const { chainId } = await params;
  const chain = getChainConfigByChainId(Number(chainId));
  const upstream = chain && serverRpcOverride(chain.slug);
  if (!upstream) return refuse(404, "no backup RPC for this chain");

  if (declaredBodyTooLarge(req, MAX_BODY_BYTES)) return refuse(413, "body too large");
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return refuse(413, "body too large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse(400, "invalid JSON");
  }
  const checked = checkEvmRpcBody(body);
  if (!checked.ok) return refuse(400, checked.reason);
  if (!take(clientRateLimitKey(req), checked.calls, Date.now())) return refuse(429, "rate limited");

  try {
    const res = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: text,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    return new NextResponse(await res.text(), {
      status: res.status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch {
    return refuse(502, "upstream unavailable");
  }
}
