import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("pool", "pool");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
