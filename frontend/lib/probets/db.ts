// Server-only Supabase access for PROBETS.
//
// Every PROBETS write goes through the service role, never the anon key: the
// balance and ledger tables have no RLS policy that would be safe to expose,
// because "may this wallet spend this balance" is a question only a verified
// signature can answer, and RLS has no way to see one. So the tables stay
// closed and the API routes are the only door.
import { createClient } from "@supabase/supabase-js";

export const probetsDb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

/** The wallet users deposit into and get paid out of.
 *
 *  Left unset means deposits are OFF, not defaulted to some other address the
 *  platform happens to control — sending user funds to the fee wallet by
 *  accident would mix custody money with revenue and make the ledger
 *  impossible to reconcile against a real balance.
 */
export function custodialAddress(): `0x${string}` | null {
  const addr = process.env.PROBETS_CUSTODIAL_ADDRESS?.trim();
  return addr && /^0x[0-9a-fA-F]{40}$/.test(addr) ? (addr as `0x${string}`) : null;
}

/** The ledger's reserved holder for the platform's own cut. Not a real wallet
 *  — it exists so that the sum of every balance row equals what the custodial
 *  wallet must be holding. See apply_probets_settlement. */
export const PLATFORM_LEDGER_ACCOUNT = "PLATFORM";
