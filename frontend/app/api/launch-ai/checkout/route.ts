import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";
import { getStripe } from "@/lib/stripeClient";
import { LAUNCH_TIER_PRICING, type PaidTier } from "@/lib/launchPricing";

const VALID_TIERS = new Set(Object.keys(LAUNCH_TIER_PRICING));

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { draftId, creatorWallet, tier } = body ?? {};

  if (!draftId || !creatorWallet || !isAddress(creatorWallet)) {
    return NextResponse.json({ error: "Missing/invalid draftId or creatorWallet" }, { status: 400 });
  }
  if (!tier || typeof tier !== "string" || !VALID_TIERS.has(tier)) {
    return NextResponse.json({ error: "Invalid tier" }, { status: 400 });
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

  // Stripe's Checkout Sessions reject a genuinely $0.00 line item outright
  // (their minimum charge is $0.50) — when a tier is priced at 0 (testing),
  // just mark it paid directly instead of ever calling Stripe.
  if (pricing.usdCents <= 0) {
    const updated = await updateDraft(draft.id, {
      paid_tiers: {
        ...draft.paid_tiers,
        [tier]: { method: "stripe", amount: "0", paidAt: new Date().toISOString() },
      },
    });
    return NextResponse.json({ free: true, paidTiers: updated.paid_tiers });
  }

  // Embedded (not the redirect-to-stripe.com hosted page) — renders inline
  // via @stripe/react-stripe-js's <EmbeddedCheckout> on the wizard itself.
  // redirect_on_completion: "never" + no return_url keeps the whole flow
  // in-page: Stripe shows its own confirmation state inside the same
  // iframe instead of navigating the browser anywhere. The client learns
  // completion via EmbeddedCheckoutProvider's onComplete callback, then
  // polls the draft until the webhook (checkout.session.completed) marks
  // the tier paid server-side.
  const stripe = getStripe();
  const session = await stripe.checkout.sessions.create({
    ui_mode: "embedded",
    mode: "payment",
    redirect_on_completion: "never",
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
  });

  return NextResponse.json({ clientSecret: session.client_secret });
}
