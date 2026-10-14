import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("disperse", "disperse");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
