import type { Metadata } from "next";
import "./globals.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  metadataBase: new URL("https://hoodxchange.com"),
  title: "HoodXchange — Launchpad for the People",
  description:
    "Fair-launch tokens with locked Uniswap V3 liquidity from block one. No presale, no rugs, no team allocation — just fair launches, vetted projects, and a community-first launchpad.",
  icons: {
    icon: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    title: "HoodXchange — Launchpad for the People",
    description: "Fair-launch tokens with locked Uniswap V3 liquidity from block one.",
    url: "https://hoodxchange.com",
    siteName: "HoodXchange",
    images: [{ url: "/og-banner.png", width: 1200, height: 400 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "HoodXchange — Launchpad for the People",
    description: "Fair-launch tokens with locked Uniswap V3 liquidity from block one.",
    images: ["/og-banner.png"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
