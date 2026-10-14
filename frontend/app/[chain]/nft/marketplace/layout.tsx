import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("nftMarketplace", "nft", "/marketplace");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
