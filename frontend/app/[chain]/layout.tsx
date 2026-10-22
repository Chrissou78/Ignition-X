import { notFound } from "next/navigation";
import { ComingSoonChain } from "@/components/ComingSoonChain";
import { resolveChain } from "@/lib/resolveChain";
import { comingSoonMetadata, apexMetadata } from "@/lib/seo/routeMetadata";
import { noindexMetadata } from "@/lib/seo/pageMetadata";
import type { Metadata } from "next";

const boardMetadata = apexMetadata("board", "");

// Live chain: the board's metadata, as before. Coming soon: noindex, no canonical. Unknown: the page 404s, so the
// metadata is only a fallback.
export async function generateMetadata(props: { params: Promise<{ chain: string }> }): Promise<Metadata> {
  const r = resolveChain((await props.params).chain);
  if (r.kind === "coming-soon") return comingSoonMetadata(r.entry);
  if (r.kind === "unknown") return noindexMetadata("board");
  return boardMetadata(props);
}

export default async function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  const r = resolveChain((await params).chain);
  if (r.kind === "unknown") notFound();
  if (r.kind === "coming-soon") return <ComingSoonChain entry={r.entry} />;
  return children;
}
