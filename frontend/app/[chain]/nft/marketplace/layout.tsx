import { noindexMetadata } from "@/lib/seo/routeMetadata";

// Admin-only for now (AdminGate), so not indexed. Switch back to featureMetadata when it opens to everyone.
export const metadata = noindexMetadata("nftMarketplace");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
