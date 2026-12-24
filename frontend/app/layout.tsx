import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Space_Grotesk } from "next/font/google";
import "./globals.css";
import { Providers } from "./providers";
import { SubdomainProvider } from "@/lib/subdomain-context";
import { canonicalSubdomain } from "@/lib/chainRegistry";
import { siteJsonLd } from "@/lib/seo/jsonLd";

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-display",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://ignition-x.com"),
  title: {
    default: "Ignition X — Launchpad for the People",
    template: "%s | Ignition X",
  },
  // The affiliation clause is carried in the metadata, not just the footer,
  // because automated brand-protection scanners read the served HTML head.
  // A disclaimer that lives only in the rendered body is one they may never
  // reach.
  description:
    "Launchpad for the people — fair launches, LP locked forever, fees fund staking rewards and burns. An independent project, not affiliated with or endorsed by Robinhood Markets, Inc. No accounts, no login, no credentials ever requested.",
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/brand/ignitionx-logo-32.png", sizes: "32x32", type: "image/png" },
      { url: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    title: "Ignition X — Launchpad for the People",
    description:
      "Fair launches, LP locked forever, fees fund staking rewards and burns. An independent project, not affiliated with or endorsed by Robinhood Markets, Inc.",
    url: "https://ignition-x.com",
    siteName: "Ignition X",
    // A real 1200x630, cover-fitted from the Ignition X banner.
    images: [{ url: "/brand/og-1200x630.jpg", width: 1200, height: 630, alt: "Ignition X — Launchpad for the people" }],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Ignition X — Launchpad for the People",
    description:
      "Fair launches, LP locked forever, fees fund staking rewards and burns. An independent project, not affiliated with or endorsed by Robinhood Markets, Inc.",
    images: ["/brand/og-1200x630.jpg"],
  },
};

// Browser chrome (mobile address bar, PWA splash) in the board's charcoal
// rather than the default white.
export const viewport: Viewport = {
  themeColor: "#0A0D11",
};

// Root domain used to detect "no ecosystem-feature subdomain" requests
// (apex site, www, local dev) so they don't get misread as a feature slug.
const ROOT_DOMAIN = "ignition-x.com";
const DEFAULT_SUBDOMAIN = "ignitionx";
const NON_FEATURE_PREFIXES = new Set(["www", "localhost", "127"]);

function resolveSubdomain(host: string): string {
  const hostname = host.split(":")[0]; // strip port for local dev
  if (hostname === ROOT_DOMAIN || hostname === `www.${ROOT_DOMAIN}`) return DEFAULT_SUBDOMAIN;
  if (hostname === "localhost" || hostname.startsWith("127.")) return DEFAULT_SUBDOMAIN;

  const firstLabel = hostname.split(".")[0];
  if (NON_FEATURE_PREFIXES.has(firstLabel)) return DEFAULT_SUBDOMAIN;

  return canonicalSubdomain(firstLabel);
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const headersList = await headers();
  const host = headersList.get("host") || "";
  const subdomain = resolveSubdomain(host);

  return (
    <html lang="en" className={spaceGrotesk.variable}>
      <body>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(siteJsonLd()) }} />
        <SubdomainProvider subdomain={subdomain}>
          <Providers>{children}</Providers>
        </SubdomainProvider>
      </body>
    </html>
  );
}
