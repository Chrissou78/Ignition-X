// Server-only helpers for public.project_drafts — every Launch Wizard API
// route goes through these rather than touching Supabase directly, so the
// service-role client and the ownership check live in exactly one place.
// NEVER import this from client components: SUPABASE_SERVICE_ROLE_KEY must
// never reach the browser (project_drafts has no RLS policy at all, so the
// anon key can't read/write it regardless — this key is what bypasses that).
// Only ever imported from route.ts files under app/api/, matching every
// other server-secret-gated route in this codebase (e.g. save-metadata).
import { createClient } from "@supabase/supabase-js";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export interface PaidTierRecord {
  method: "onchain" | "stripe" | "free";
  amount: string;
  txHash?: string;
  stripeSessionId?: string;
  paidAt: string;
}

export interface ProjectDraft {
  id: number;
  chain_id: number;
  creator_wallet: string;
  slug: string;
  narrative: string;
  name_options: string[] | null;
  name_regenerations: number;
  chosen_name: string | null;
  chosen_ticker: string | null;
  description: string | null;
  logo_url: string | null;
  banner_url: string | null;
  website_html: string | null;
  website_url: string | null;
  twitter_url: string | null;
  telegram_url: string | null;
  discord_url: string | null;
  paid_tiers: Record<string, PaidTierRecord>;
  status: "draft" | "launched" | "abandoned";
  launched_token_address: string | null;
  created_at: string;
  updated_at: string;
}

// Draft ids aren't secret (they're used in a URL path), so ownership is
// enforced by requiring the caller to also present the creator_wallet the
// draft was created with — a lightweight check, deliberately not a signed
// message like the real on-chain actions elsewhere in this app (see
// app/api/save-metadata). Nothing of real value moves through a draft
// itself: funds only move via the wallet's own signed launch tx, a
// separately-verified on-chain payment tx, or a Stripe webhook whose
// signature is checked independently — none of which trust this check
// alone. Worst case of someone guessing a wallet address is tampering with
// unlaunched draft text/images, not money.
export async function getOwnedDraft(id: number, creatorWallet: string): Promise<ProjectDraft | null> {
  const { data, error } = await supabaseAdmin.from("project_drafts").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (data.creator_wallet.toLowerCase() !== creatorWallet.toLowerCase()) return null;
  return data as ProjectDraft;
}

// Unlike getOwnedDraft, does NOT check ownership — only for contexts that
// have no wallet to check against but their own independent trust boundary
// (currently just the Stripe webhook, gated on its verified signature).
export async function getDraftByIdRaw(id: number): Promise<ProjectDraft | null> {
  const { data, error } = await supabaseAdmin.from("project_drafts").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return (data as ProjectDraft) ?? null;
}

// Takes the chain's SLUG (e.g. "robinhood"), not its EVM chain id — the
// client only ever knows the latter, but project_drafts.chain_id is a FK
// into public.chains(id), a separate Supabase-internal row id. Same
// slug->row-id resolution every other write in this codebase does (see
// app/[chain]/create/page.tsx's post-launch metadata save).
export async function createDraft(params: {
  chainSlug: string;
  creatorWallet: string;
  narrative: string;
}): Promise<ProjectDraft> {
  const { data: chainRow, error: chainRowError } = await supabaseAdmin
    .from("chains")
    .select("id")
    .eq("slug", params.chainSlug)
    .single();
  if (chainRowError || !chainRow) throw new Error(`Unknown chain slug: ${params.chainSlug}`);

  const slug = await generateUniqueSlug();
  const { data, error } = await supabaseAdmin
    .from("project_drafts")
    .insert({
      chain_id: chainRow.id,
      creator_wallet: params.creatorWallet.toLowerCase(),
      slug,
      narrative: params.narrative.slice(0, 2000),
    })
    .select("*")
    .single();
  if (error) throw error;
  return data as ProjectDraft;
}

export async function updateDraft(id: number, patch: Partial<ProjectDraft>): Promise<ProjectDraft> {
  const { data, error } = await supabaseAdmin
    .from("project_drafts")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;
  return data as ProjectDraft;
}

export async function getDraftBySlug(slug: string): Promise<ProjectDraft | null> {
  const { data, error } = await supabaseAdmin.from("project_drafts").select("*").eq("slug", slug).maybeSingle();
  if (error) throw error;
  return (data as ProjectDraft) ?? null;
}

const SLUG_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
function randomSlugSuffix(len = 6): string {
  let out = "";
  for (let i = 0; i < len; i++) out += SLUG_ALPHABET[Math.floor(Math.random() * SLUG_ALPHABET.length)];
  return out;
}

// Slugs are assigned at draft-creation time, before a name/ticker exists
// (the wizard's very first step), so they can't be derived from the
// project's name — just a short random, URL-safe id. Collision odds are
// negligible (36^6 ≈ 2.2B) but checked anyway since it's one cheap query.
async function generateUniqueSlug(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = randomSlugSuffix();
    const { data } = await supabaseAdmin.from("project_drafts").select("id").eq("slug", candidate).maybeSingle();
    if (!data) return candidate;
  }
  throw new Error("Could not generate a unique slug");
}
