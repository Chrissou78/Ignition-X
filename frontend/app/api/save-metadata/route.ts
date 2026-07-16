// frontend/app/api/save-metadata/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { error } = await supabaseAdmin.from("launch_metadata").insert({
    chain_id: body.chainId,
    token_address: body.tokenAddress.toLowerCase(),
    description: body.description || null,
    logo_url: body.logoUrl || null,
    banner_url: body.bannerUrl || null,
    website_url: body.websiteUrl || null,
    twitter_url: body.twitterUrl || null,
    telegram_url: body.telegramUrl || null,
    discord_url: body.discordUrl || null,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
