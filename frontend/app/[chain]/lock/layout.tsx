import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("lock", "lock");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
