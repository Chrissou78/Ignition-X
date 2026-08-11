// Creator services — shown on the staking/profile page (app/[chain]/stake/
// page.tsx) to any wallet that has launched at least one token. Deliberately
// a plain data list rather than a DB table for now: no payment flow exists
// yet (see each item's `fulfillment`), so there's nothing to persist beyond
// "here's what's on offer and how to get it." Add new items here as the
// user provides them — bumps/callers/open mic are known to be coming later
// per the original ask, just not detailed yet.
export interface CreatorService {
  id: string;
  name: string;
  description: string;
  price: string; // display string — "Free", "$200/week", etc.
  fulfillment:
    | { type: "link"; label: string; href: string } // fully self-serve, no payment needed
    | { type: "contact"; label: string; href: string; note?: string }; // manual for now, payment integration pending
}

export const CREATOR_SERVICES: CreatorService[] = [
  {
    id: "buybot",
    name: "BuyBot",
    description: "Automated buy alerts for your token, posted live to your community.",
    price: "Free",
    fulfillment: { type: "link", label: "Connect @HoodXBuyBot", href: "https://t.me/HoodXBuyBot" },
  },
  {
    id: "raids",
    name: "Raids",
    description: "24/7 access to 10 raiders to boost engagement on your project's posts.",
    price: "$200/week",
    fulfillment: {
      type: "contact",
      label: "Contact @chrissou78",
      href: "https://t.me/chrissou78",
      note: "Manual for now — a crypto-transfer-only payment flow is coming.",
    },
  },
  {
    id: "trending-volume-bot",
    name: "Trending & Volume Bot",
    description: "Best-in-class automated trending and volume boosting for your token.",
    price: "10% of deposit",
    fulfillment: { type: "link", label: "Connect @hoodxbumpsbot", href: "https://t.me/hoodxbumpsbot" },
  },
  {
    id: "whale-gated-group",
    name: "Whale Gated Group Bot",
    description:
      "Follow your whales and keep your Telegram group gated to holders who actually meet your minimum — staking counts toward the balance, and members can register up to 5 wallets.",
    price: "14 days free, then $10/month",
    fulfillment: { type: "link", label: "Connect @HoodxWhalebot", href: "https://t.me/HoodxWhalebot" },
  },
];
