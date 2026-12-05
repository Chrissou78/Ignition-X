// Same-origin proxy for the LI.FI API, so the LI.FI API key (LIFI_API_KEY, server-only) never ships to the browser.
// lib/lifi.ts points the SDK's apiUrl here; this adds the key and forwards to li.quest. Only the API areas the SDK
// uses are forwarded, only for this site's pages, with a per-IP rate limit.
import { NextRequest, NextResponse } from "next/server";
import { declaredBodyTooLarge } from "@/lib/clientIp";

export const dynamic = "force-dynamic";

const UPSTREAM = "https://li.quest/v1";
const API_KEY = process.env.LIFI_API_KEY || "";
const ALLOWED_ROOTS = new Set([
  "advanced", "analytics", "chains", "connections", "gas", "patcher", "quote", "relayer", "status", "token", "tokens", "tools",
]);
const FORWARDED_HEADERS = ["content-type", "x-lifi-integrator", "x-lifi-sdk", "x-lifi-widget", "x-lifi-userid"];
const MAX_BODY_BYTES = 256 * 1024;
const TIMEOUT_MS = 30_000;

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 300;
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

// Browsers send Origin on cross-site and POST requests but not on a same-origin GET, where Sec-Fetch-Site says
// "same-origin" instead. Either one must point at this site.
function fromThisSite(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const { protocol, hostname } = new URL(origin);
      if (hostname === "localhost" || hostname === "127.0.0.1") return true;
      return protocol === "https:" && (hostname === "ignition-x.com" || hostname.endsWith(".ignition-x.com"));
    } catch {
      return false;
    }
  }
  return req.headers.get("sec-fetch-site") === "same-origin";
}

async function forward(req: NextRequest, path: string[]) {
  if (!fromThisSite(req)) return NextResponse.json({ message: "forbidden" }, { status: 403 });
  if (path.length === 0 || !ALLOWED_ROOTS.has(path[0])) return NextResponse.json({ message: "not found" }, { status: 404 });
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (rateLimited(ip, Date.now())) return NextResponse.json({ message: "rate limited" }, { status: 429 });

  const headers: Record<string, string> = {};
  for (const h of FORWARDED_HEADERS) {
    const v = req.headers.get(h);
    if (v) headers[h] = v;
  }
  if (API_KEY) headers["x-lifi-api-key"] = API_KEY;

  let body: string | undefined;
  if (req.method === "POST") {
    // A declared size over the limit is refused before the body is read; the check after reading still covers a
    // missing or understated header (chunked uploads).
    if (declaredBodyTooLarge(req, MAX_BODY_BYTES)) return NextResponse.json({ message: "body too large" }, { status: 413 });
    body = await req.text();
    if (body.length > MAX_BODY_BYTES) return NextResponse.json({ message: "body too large" }, { status: 413 });
  }

  const url = `${UPSTREAM}/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  try {
    const upstream = await fetch(url, { method: req.method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    const text = await upstream.text();
    if (upstream.status >= 400 && path[0] === "advanced") logRefusedStep(path.join("/"), upstream.status, body, text);
    return new NextResponse(text, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
    });
  } catch {
    return NextResponse.json({ message: "LI.FI unavailable" }, { status: 502 });
  }
}

// A step LI.FI refused (a failed simulation, an expired quote) is otherwise only seen in the visitor's browser. One
// line in the server log with what the step was, so a reported failure can be traced to its route. No wallet address.
function logRefusedStep(path: string, status: number, body: string | undefined, response: string) {
  try {
    const s = body ? JSON.parse(body) : {};
    const a = s.action ?? {};
    const sym = (t: { symbol?: string; address?: string } | undefined) => t?.symbol ?? t?.address ?? "?";
    let message = response.slice(0, 300);
    try {
      message = JSON.parse(response).message ?? message;
    } catch {}
    console.warn(
      `[lifi] ${path} refused ${status}: ${message} | ${a.fromChainId}:${sym(a.fromToken)} -> ${a.toChainId}:${sym(a.toToken)}` +
        ` amount ${a.fromAmount} via ${s.tool ?? "?"} (${(s.includedSteps ?? []).map((x: { tool?: string }) => x.tool).join(" > ")}) slippage ${a.slippage}`,
    );
  } catch {
    console.warn(`[lifi] ${path} refused ${status}`);
  }
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  return forward(req, (await params).path);
}

export async function POST(req: NextRequest, { params }: Ctx) {
  return forward(req, (await params).path);
}
