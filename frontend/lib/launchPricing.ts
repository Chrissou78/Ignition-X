// Placeholder pricing for the Launch Wizard's paid add-ons — "to be
// defined" per the product owner; these numbers are deliberately easy to
// find and tune in one place rather than being scattered across API routes.
// usdCents drives the Stripe Checkout Session amount; ethAmount drives the
// on-chain payment path (see app/api/launch-ai/confirm-payment). Both are
// charged for the SAME tier at the SAME nominal value — no on-chain
// discount is implied, just two ways to pay it.
export type PaidTier = "banner" | "website" | "dexscreener";

export interface TierPricing {
  label: string;
  usdCents: number;
  ethAmount: string; // decimal ETH string, parsed with parseEther where used
}

export const LAUNCH_TIER_PRICING: Record<PaidTier, TierPricing> = {
  banner: { label: "AI-generated banner", usdCents: 1500, ethAmount: "0.005" },
  website: { label: "Project website", usdCents: 4900, ethAmount: "0.015" },
  dexscreener: { label: "Dexscreener enhanced profile", usdCents: 29900, ethAmount: "0.09" },
};
