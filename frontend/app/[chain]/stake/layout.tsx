import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("stake", "stake");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
