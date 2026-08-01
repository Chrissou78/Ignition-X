import { NextRequest, NextResponse } from "next/server";
import { getDraftBySlug } from "@/lib/projectDrafts";

// Public, unauthenticated — this backs the generated project website
// (launch.hoodxchange.com/<chain>/<slug>), anyone can view it. Deliberately
// returns only display-safe fields: no creator_wallet, no raw paid_tiers
// payment details (txHash/stripeSessionId aren't anyone else's business),
// just which tiers are paid as booleans.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const draft = await getDraftBySlug(slug);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({
    project: {
      slug: draft.slug,
      name: draft.chosen_name,
      ticker: draft.chosen_ticker,
      description: draft.description,
      narrative: draft.narrative,
      logoUrl: draft.logo_url,
      bannerUrl: draft.banner_url,
      status: draft.status,
      launchedTokenAddress: draft.launched_token_address,
      hasWebsiteTier: Boolean(draft.paid_tiers?.website),
      socials: {
        website: draft.website_url,
        twitter: draft.twitter_url,
        telegram: draft.telegram_url,
        discord: draft.discord_url,
      },
    },
  });
}
