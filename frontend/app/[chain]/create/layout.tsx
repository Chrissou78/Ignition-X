import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("create", "create");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
