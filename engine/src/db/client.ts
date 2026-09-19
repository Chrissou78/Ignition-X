import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Service role key — full write access, bypasses RLS. Server-side only, never
// expose to the frontend. The perp tables grant nothing to anon or
// authenticated, so this is the ONLY key that can read them.
export function serviceClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("serviceClient: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set");
  }
  return createClient(url, key, { auth: { persistSession: false } });
}
