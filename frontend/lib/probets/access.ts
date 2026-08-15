// Who is allowed to move money in PROBETS while it is in development.
//
// AdminGate on the page hides the UI; it does not stop anyone POSTing to
// /api/probets/bet with a valid signature from any wallet at all. Those
// routes verify that a wallet signed for the action — which is the right
// check for "is this really you" — but says nothing about "should you be
// here yet". This is the second check.
//
// The allowlist is the same ADMIN_WALLETS the ops console uses. Set
// PROBETS_PUBLIC=true to open betting to everyone, which is the one switch
// to flip when the product launches.
import { isAdminWallet } from "@/lib/adminAuth";

export function probetsIsPublic(): boolean {
  return process.env.PROBETS_PUBLIC === "true";
}

export function isProbetsAllowedWallet(wallet: string): boolean {
  return probetsIsPublic() || isAdminWallet(wallet);
}

/** The message a blocked wallet sees. Says what is true — it is not open yet
 *  — rather than implying the wallet did something wrong. */
export const PROBETS_CLOSED_MESSAGE =
  "PROBETS isn't open yet — it's limited to the operator wallets while it's in development.";
