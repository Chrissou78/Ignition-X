import { apexMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = apexMetadata("board", "");

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
