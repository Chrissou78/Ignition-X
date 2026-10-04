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

// Read from env so prices can be tuned (or zeroed for testing) per
// deployment without a code change/redeploy of logic — falls back to 0
// when unset, matching the "0 for testing" default already in use.
// Note: Stripe's Checkout Sessions reject a genuinely $0.00 line item
// outright (their minimum charge is $0.50), so
// app/api/launch-ai/checkout/route.ts short-circuits and marks a tier paid
// immediately without ever calling Stripe whenever usdCents is 0 — the
// on-chain path already handles a 0-value transfer fine on its own (a real
// tx, just moving 0 ETH), no special-casing needed there.
function usdCentsFromEnv(name: string): number {
  const raw = process.env[name];
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0;
}

function ethAmountFromEnv(name: string): string {
  return process.env[name] ?? "0";
}

export const LAUNCH_TIER_PRICING: Record<PaidTier, TierPricing> = {
  banner: {
    label: "AI-generated banner",
    usdCents: usdCentsFromEnv("LAUNCH_PRICE_BANNER_USD_CENTS"),
    ethAmount: ethAmountFromEnv("LAUNCH_PRICE_BANNER_ETH"),
  },
  website: {
    label: "Project website",
    usdCents: usdCentsFromEnv("LAUNCH_PRICE_WEBSITE_USD_CENTS"),
    ethAmount: ethAmountFromEnv("LAUNCH_PRICE_WEBSITE_ETH"),
  },
  dexscreener: {
    label: "Dexscreener enhanced profile",
    usdCents: usdCentsFromEnv("LAUNCH_PRICE_DEXSCREENER_USD_CENTS"),
    ethAmount: ethAmountFromEnv("LAUNCH_PRICE_DEXSCREENER_ETH"),
  },
};
