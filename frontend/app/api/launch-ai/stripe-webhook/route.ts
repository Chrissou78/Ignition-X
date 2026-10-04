import { NextRequest, NextResponse } from "next/server";
import { getStripe } from "@/lib/stripeClient";
import { getDraftByIdRaw, updateDraft } from "@/lib/projectDrafts";

// Stripe webhooks must read the RAW request body — constructEvent verifies
// the signature against the exact bytes Stripe sent, which a parsed/
// re-serialized JSON body would not byte-for-byte match.
export async function POST(req: NextRequest) {
  const signature = req.headers.get("stripe-signature");
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!signature || !webhookSecret) {
    return NextResponse.json({ error: "Missing signature or webhook secret" }, { status: 400 });
  }

  const rawBody = await req.text();
  const stripe = getStripe();

  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err: any) {
    console.error("[stripe-webhook] signature verification failed:", err.message);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as any;
    const draftId = Number(session.metadata?.draftId);
    const tier = session.metadata?.tier as string | undefined;

    if (!draftId || !tier) {
      console.error("[stripe-webhook] session missing draftId/tier metadata:", session.id);
      return NextResponse.json({ received: true });
    }

    // Reads/writes the draft directly by id, not through the wallet-based
    // ownership check the other routes use — Stripe's own verified webhook
    // signature (checked above) IS the trust boundary here, there's no
    // wallet in a Stripe event to check against.
    const draft = await getDraftByIdRaw(draftId);
    if (draft && !draft.paid_tiers?.[tier]) {
      await updateDraft(draft.id, {
        paid_tiers: {
          ...draft.paid_tiers,
          [tier]: { method: "stripe", amount: "", stripeSessionId: session.id, paidAt: new Date().toISOString() },
        },
      });
    }
  }

  return NextResponse.json({ received: true });
}
