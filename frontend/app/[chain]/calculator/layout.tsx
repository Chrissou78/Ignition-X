import { apexMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = apexMetadata("calculator", "/calculator");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
