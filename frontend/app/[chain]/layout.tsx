import { notFound } from "next/navigation";
import { ComingSoonChain } from "@/components/ComingSoonChain";
import { resolveChain } from "@/lib/resolveChain";
import { chainMetadata } from "@/lib/seo/routeMetadata";

// Live chain: the board's metadata, as before. Coming soon: noindex, no canonical. Unknown: the page 404s.
export const generateMetadata = chainMetadata;

export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  const r = resolveChain((await params).chain);
  if (r.kind === "unknown") notFound();
  if (r.kind === "coming-soon") return <ComingSoonChain entry={r.entry} />;
  return children;
}
