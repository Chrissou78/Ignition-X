import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft } from "@/lib/projectDrafts";
import { getStripe } from "@/lib/stripeClient";
import { LAUNCH_TIER_PRICING, type PaidTier } from "@/lib/launchPricing";

const VALID_TIERS = new Set(Object.keys(LAUNCH_TIER_PRICING));

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { draftId, creatorWallet, tier, chainSlug } = body ?? {};

  if (!draftId || !creatorWallet || !isAddress(creatorWallet)) {
    return NextResponse.json({ error: "Missing/invalid draftId or creatorWallet" }, { status: 400 });
  }
  if (!tier || typeof tier !== "string" || !VALID_TIERS.has(tier)) {
    return NextResponse.json({ error: "Invalid tier" }, { status: 400 });
  }
  if (!chainSlug || typeof chainSlug !== "string") {
    return NextResponse.json({ error: "Missing chainSlug" }, { status: 400 });
  }

  const draft = await getOwnedDraft(Number(draftId), creatorWallet);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.status !== "draft") {
    return NextResponse.json({ error: "This project has already been launched" }, { status: 409 });
  }
  if (draft.paid_tiers?.[tier]) {
    return NextResponse.json({ error: "Already paid" }, { status: 409 });
  }

  const pricing = LAUNCH_TIER_PRICING[tier as PaidTier];
  const origin = req.nextUrl.origin;

  const stripe = getStripe();
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    payment_method_types: ["card"],
    line_items: [
      {
        price_data: {
          currency: "usd",
          product_data: { name: pricing.label },
          unit_amount: pricing.usdCents,
        },
        quantity: 1,
      },
    ],
    // draftId/tier travel in metadata so the webhook (which only ever gets
    // the Stripe event, not this request) knows exactly what to mark paid.
    metadata: { draftId: String(draft.id), tier },
    // Back to the WIZARD (not the project page — nothing's launched yet at
    // payment time), so it can resume exactly where the user left off once
    // the webhook has marked this tier paid.
    success_url: `${origin}/${chainSlug}?draftId=${draft.id}&paid=${tier}`,
    cancel_url: `${origin}/${chainSlug}?draftId=${draft.id}&cancelled=${tier}`,
  });

  return NextResponse.json({ checkoutUrl: session.url });
}
