import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";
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
        [tier]: { method: "free", amount: "0", paidAt: new Date().toISOString() },
      },
    });
    return NextResponse.json({ free: true, paidTiers: updated.paid_tiers });
  }

  // Standard hosted Checkout Session — the client opens session.url in a
  // small popup window rather than navigating the main tab, so no
  // Stripe.js/publishable key or embedded-checkout plumbing is needed here
  // at all, just the URL.
  const stripe = getStripe();
  const origin = req.nextUrl.origin;
  const returnPath = `/${chainSlug ?? ""}?draftId=${draft.id}&paid=${tier}`;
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
    // These only matter if the popup navigates on its own (success/cancel
    // buttons inside Stripe's page) — the opener window polls the draft
    // independently and doesn't rely on either URL loading.
    success_url: `${origin}${returnPath}&stripe=success`,
    cancel_url: `${origin}${returnPath}&stripe=cancelled`,
  });

  return NextResponse.json({ checkoutUrl: session.url });
}
