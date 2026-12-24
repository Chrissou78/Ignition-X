import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isAddress } from "viem";
import { getChainConfig } from "@/config/chains";
import { getTokenSeo } from "@/lib/seo/tokenSeoFetch";
import { feeModeWords } from "@/lib/seo/tokenSeo";
import { getLogoDataUrl } from "@/lib/seo/ogLogoFetch";

export const runtime = "nodejs";
export const alt = "Ignition X token";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

type Params = { params: Promise<{ chain: string; address: string }> };

// Brand colours from tailwind.config.js: bg, panel, raise, ignite, cream, muted, line.
const C = { bg: "#0A0D11", panel: "#12161B", raise: "#232A31", ignite: "#3AA8FF", cream: "#E6EAED", muted: "#8B949C", line: "#2A3138" };

// Without the brand mark if the file cannot be read: a card without it beats no card.
async function brandLogo(): Promise<string | null> {
  try {
    const buf = await readFile(join(process.cwd(), "public/brand/ignitionx-logo-256.png"));
    return `data:image/png;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

// The token's share card. An unknown, hidden or in-stealth token gets the plain brand card, so nothing leaks.
export default async function Image({ params }: Params) {
  const { chain, address } = await params;
  const c = getChainConfig(chain);
  const t = c && isAddress(address) ? await getTokenSeo(c.slug, address) : null;
  const brand = await brandLogo();
  const logo = t?.logoUrl ? await getLogoDataUrl(t.logoUrl) : null;
  const fee = t ? feeModeWords(t.feeMode) : null;
  const facts = t ? [`Pair ${clip(t.pair, 10)}`, fee ? fee[0].toUpperCase() + fee.slice(1) : null, t.taxBps > 0 ? `${t.taxBps / 100}% creator tax` : null].filter(Boolean) as string[] : [];

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 64, background: `linear-gradient(135deg, ${C.bg} 0%, ${C.panel} 60%, #0E1B2C 100%)`, color: C.cream, fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          {brand ? <img src={brand} width={56} height={56} alt="" /> : null}
          <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: 2 }}>IGNITION X</div>
        </div>
        {t ? (
          <div style={{ display: "flex", alignItems: "center", gap: 40 }}>
            {logo ? (
              <img src={logo} width={200} height={200} style={{ borderRadius: 100, objectFit: "cover" }} alt="" />
            ) : (
              <div style={{ width: 200, height: 200, borderRadius: 100, background: C.raise, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 72, fontWeight: 900, color: C.ignite }}>
                {t.symbol.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 760 }}>
              <div style={{ fontSize: 68, fontWeight: 900, lineHeight: 1.05 }}>{t.name.length > 28 ? `${t.name.slice(0, 27)}…` : t.name}</div>
              <div style={{ fontSize: 40, color: C.ignite, fontWeight: 800 }}>{`$${clip(t.symbol, 14)}`}</div>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", fontSize: 64, fontWeight: 900 }}>Launchpad for the people</div>
        )}
        <div style={{ display: "flex", gap: 16, fontSize: 28, color: C.muted }}>
          {(t ? [...facts, "Liquidity locked for good"] : ["No mempool", "Liquidity locked for good", "Fees go where you decide"]).map((f) => (
            <div key={f} style={{ display: "flex", padding: "8px 18px", border: `2px solid ${C.line}`, borderRadius: 999 }}>{f}</div>
          ))}
        </div>
      </div>
    ),
    // ImageResponse defaults to an immutable one-year cache; a token's logo, tax or visibility can change, so five minutes.
    { ...size, headers: { "cache-control": "public, max-age=300, s-maxage=300" } },
  );
}
