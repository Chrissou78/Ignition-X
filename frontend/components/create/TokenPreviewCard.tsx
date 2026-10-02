"use client";

// What the token will look like once it exists — banner, logo, name,
// ticker, its links and fee pill — so a creator sees the result before
// paying for it. Images are previewed from the picked files locally; nothing
// is uploaded until Launch.
import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { XIcon, TelegramIcon, DiscordIcon } from "@/components/icons/BrandIcons";
import { PlatformIcon } from "@/components/icons/PlatformIcons";
import { CustomSocialIcon } from "@/components/icons/CustomSocialIcons";
import { CUSTOM_SOCIAL_PLATFORM, type ExtraSocial } from "@/lib/socialPlatforms";
import { FeeModePill } from "@/components/FeeModePill";
import type { MainSocials } from "@/components/create/MainSocialFields";

// One blob URL per picked file, not per render: the create page re-renders
// every second from its cooldown timer, and a fresh URL each time would keep
// swapping the <img> src out before it finished loading (the same reason
// ImagePicker does this).
function useObjectUrl(file: File | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setUrl(null); return; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url;
}

type Icon = React.ComponentType<{ size?: number; className?: string }>;

function LinkChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center justify-center w-7 h-7 rounded-full border border-line text-muted">
      {children}
    </span>
  );
}

export function TokenPreviewCard({
  name, symbol, description, logoFile, bannerFile, socials, extraSocials, creatorFees,
}: {
  name: string;
  symbol: string;
  description: string;
  logoFile: File | null;
  bannerFile: File | null;
  socials: MainSocials;
  extraSocials: ExtraSocial[];
  creatorFees: boolean;
}) {
  const logo = useObjectUrl(logoFile);
  const banner = useObjectUrl(bannerFile);
  const links = (
    [
      socials.website.trim() && { key: "website", Icon: Globe },
      socials.twitter.trim() && { key: "twitter", Icon: XIcon },
      socials.telegram.trim() && { key: "telegram", Icon: TelegramIcon },
      socials.discord.trim() && { key: "discord", Icon: DiscordIcon },
    ] as const
  ).filter(Boolean) as { key: string; Icon: Icon }[];
  const extras = extraSocials.filter((r) => r.url.trim());
  const ticker = symbol.trim().toUpperCase();

  return (
    <div>
      <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-muted mb-2 px-1">Preview</div>
      <div className="rounded-panel border border-line overflow-hidden bg-grad-panel shadow-panel">
        {/* 3:1, the ratio the banner picker enforces, so what shows here is
            the whole image rather than a crop of it. */}
        <div className="aspect-[3/1] relative bg-bg-2">
          {/* The empty state is a dimmed steel sheen: it says "a banner goes
              here" without out-shining the logo and name underneath it. */}
          <div className="absolute inset-0 bg-grad-metal opacity-30" />
          {banner && <img src={banner} alt="" className="absolute inset-0 w-full h-full object-cover" />}
        </div>
        <div className="px-5 pb-5 -mt-9 relative">
          <div className="w-[70px] h-[70px] rounded-2xl border-2 border-silver/60 shadow-goldGlow bg-bg overflow-hidden flex items-center justify-center">
            {logo ? (
              <img src={logo} alt="" className="w-full h-full object-cover" />
            ) : (
              <span className="text-3xl font-display font-bold text-ignite">{ticker.charAt(0) || "?"}</span>
            )}
          </div>
          <div className="mt-3 flex items-center gap-2 min-w-0">
            <div className={`font-display font-black text-xl leading-tight truncate min-w-0 ${name.trim() ? "" : "text-muted"}`}>
              {name.trim() || "Your token"}
            </div>
            <span className="shrink-0">
              <FeeModePill feeMode={creatorFees ? "creator" : "stakers"} size="md" />
            </span>
          </div>
          <div className={`text-[13px] font-mono font-bold mt-0.5 ${ticker ? "text-ignite" : "text-muted"}`}>
            ${ticker || "TICKER"}
          </div>
          <p className={`text-xs mt-3 leading-relaxed line-clamp-3 break-words ${description.trim() ? "text-cream/90" : "text-muted/70 italic"}`}>
            {description.trim() || "Your description shows here."}
          </p>
          {(links.length > 0 || extras.length > 0) && (
            <div className="mt-4 flex items-center gap-1.5 flex-wrap">
              {links.map(({ key, Icon }) => (
                <LinkChip key={key}><Icon size={13} /></LinkChip>
              ))}
              {extras.map((r, i) => (
                <LinkChip key={`extra-${i}`}>
                  {r.platform === CUSTOM_SOCIAL_PLATFORM
                    ? <CustomSocialIcon id={r.icon ?? ""} size={13} />
                    : <PlatformIcon platform={r.platform} size={13} />}
                </LinkChip>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
