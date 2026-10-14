import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("bet", "bet");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
