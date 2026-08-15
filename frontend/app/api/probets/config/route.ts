// What the deposit panel needs to know: where to send funds, and what the
// platform will accept.
//
// The custodial address lives in a server env var rather than the client
// bundle so it can be rotated without a redeploy, and so a page that renders
// before it is set says "deposits are off" instead of showing a blank
// address that money could be sent to.
import { NextResponse } from "next/server";
import { custodialAddress } from "@/lib/probets/db";
import { MIN_LIQUIDITY_USD, MAX_POOL_SHARE } from "@/lib/probets/pricing";
import { PLATFORM_FEE_BPS } from "@/lib/probets/odds";

export const dynamic = "force-dynamic";

export async function GET() {
  const custodial = custodialAddress();
  return NextResponse.json({
    depositsEnabled: !!custodial,
    custodialAddress: custodial,
    minLiquidityUsd: MIN_LIQUIDITY_USD,
    maxPoolSharePct: MAX_POOL_SHARE * 100,
    platformFeePct: PLATFORM_FEE_BPS / 100,
  });
}
