import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("nft", "nft");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
