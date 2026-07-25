// frontend/app/api/moonpay-sign/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createHmac } from "crypto";

// MoonPay requires every widget URL to carry an HMAC-SHA256 signature over
// its query string (leading "?" included), keyed by the account's secret
// key — otherwise production rejects the request outright. The secret key
// must never reach the browser, so the React SDK's onUrlSignatureRequested
// hook calls back here for every URL it generates.
export async function POST(req: NextRequest) {
  const secretKey = process.env.MOONPAY_SECRET_KEY;
  if (!secretKey) {
    return NextResponse.json({ error: "MoonPay is not configured" }, { status: 500 });
  }

  const { url } = await req.json();
  if (!url || typeof url !== "string") {
    return NextResponse.json({ error: "Missing url" }, { status: 400 });
  }

  let query: string;
  try {
    query = new URL(url).search;
  } catch {
    return NextResponse.json({ error: "Invalid url" }, { status: 400 });
  }

  const signature = createHmac("sha256", secretKey).update(query).digest("base64");
  return NextResponse.json({ signature });
}
