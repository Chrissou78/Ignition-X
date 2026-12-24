import type { Metadata } from "next";
import { buildPageMetadata } from "@/lib/seo/pageMetadata";
import { apexCanonical } from "@/lib/seo/canonical";

export const metadata: Metadata = buildPageMetadata("docs", apexCanonical("/docs"));

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
