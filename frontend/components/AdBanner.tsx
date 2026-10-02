"use client";
import { useQuery } from "@tanstack/react-query";
import { getActiveAd } from "@/lib/api";
import { isSafeUrl } from "@/lib/url-safety";

export function AdBanner({ chainId }: { chainId: number }) {
  const { data: ad } = useQuery({ queryKey: ["activeAd", chainId], queryFn: () => getActiveAd(chainId) });

  if (!ad) {
    return (
      <a href="mailto:contact@ignition-x.com" className="block w-full h-16 border border-dashed border-line rounded-lg flex items-center justify-center text-muted text-sm hover:border-silver">
        Advertise here — contact us
      </a>
    );
  }

  // Fix M3: reject anything that isn't a plain https:// URL before it ever
  // reaches href/src. Blocks javascript:, data:, vbscript:, file:, etc.
  const safeLink = isSafeUrl(ad.link_url) ? ad.link_url : null;
  const safeImage = isSafeUrl(ad.image_url) ? ad.image_url : null;

  if (!safeLink || !safeImage) {
    // Fail closed: don't render a banner with an unsafe or malformed URL.
    return null;
  }

  return (
    <a
      href={safeLink}
      target="_blank"
      rel="noopener noreferrer"
      className="block w-full h-16 rounded-lg overflow-hidden border border-line"
    >
      <img src={safeImage} alt={ad.advertiser} className="w-full h-full object-cover" />
    </a>
  );
}
