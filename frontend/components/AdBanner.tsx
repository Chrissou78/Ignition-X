"use client";
import { useQuery } from "@tanstack/react-query";
import { getActiveAd } from "@/lib/api";

export function AdBanner({ chainId }: { chainId: number }) {
  const { data: ad } = useQuery({ queryKey: ["activeAd", chainId], queryFn: () => getActiveAd(chainId) });

  if (!ad) {
    return (
      <a href="mailto:ads@yourproject.xyz" className="block w-full h-16 border border-dashed border-line rounded-lg flex items-center justify-center text-muted text-sm hover:border-gold">
        Advertise here — contact us
      </a>
    );
  }

  return (
    <a href={ad.link_url} target="_blank" rel="noreferrer" className="block w-full h-16 rounded-lg overflow-hidden border border-line">
      <img src={ad.image_url} alt={ad.advertiser} className="w-full h-full object-cover" />
    </a>
  );
}
