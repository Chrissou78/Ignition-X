import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";
import { Providers } from "./providers";
import { SubdomainProvider } from "@/lib/subdomain-context";

export const metadata: Metadata = {
  metadataBase: new URL("https://hoodxchange.com"),
  title: {
    default: "HoodXchange — Launchpad for the People",
    template: "%s | HoodXchange",
  },
  description: "Launchpad for the people — fair launches, LP locked forever, fees shared with creators.",
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-icon.png",
  },
  openGraph: {
    title: "HoodXchange — Launchpad for the People",
    description: "Fair launches, LP locked forever, fees shared with creators.",
    url: "https://hoodxchange.com",
    siteName: "HoodXchange",
    images: [{ url: "/logo.png", width: 1200, height: 630 }],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "HoodXchange — Launchpad for the People",
    description: "Fair launches, LP locked forever, fees shared with creators.",
    images: ["/logo.png"],
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const headersList = await headers();
  const host = headersList.get("host") || "";
  const subdomain = host.split(":")[0].split(".")[0];

  return (
    <html lang="en">
      <body>
        <SubdomainProvider subdomain={subdomain}>
          <Providers>{children}</Providers>
        </SubdomainProvider>
      </body>
    </html>
  );
}
