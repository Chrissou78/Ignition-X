// frontend/lib/secondHopGuard.ts
//
// Guards the SECOND leg of a two-transaction cross-chain swap.
//
// The bug this exists to prevent: a Solana -> Robinhood swap into a
// freshly-launched project token runs as two transactions — LI.FI bridges
// into native ETH on Robinhood (tx 1), then a local router swaps that ETH
// into the project token (tx 2). Tx 1's ETH is delivered to whichever EVM
// address was connected when the QUOTE was fetched. Tx 2 is an ordinary
// same-chain swap signed by whichever EVM address is connected WHEN THE
// USER CLICKS. Nothing used to tie those two together.
//
// So if the connected EVM account changed in between — trivially easy with
// a multi-account wallet like Phantom, which holds a Solana account AND an
// EVM account, or simply by switching accounts in MetaMask — tx 2 would
// happily spend the NEW wallet's own pre-existing ETH for the bridged
// amount, while the actually-bridged ETH sat untouched in the original
// receiving wallet. The user ends up having "made a swap with funds they
// never received".
//
// useLifiQuote already guards the mirror-image case for the SOURCE wallet
// (see its quoteFromAddress comment); this is the missing destination-side
// half of that same idea, plus a balance check as defense in depth.

export type SecondHopBlock =
  | { ok: true }
  | { ok: false; reason: "wallet-mismatch"; recipient: string; connected: string }
  | { ok: false; reason: "insufficient-balance"; required: bigint; available: bigint }
  | { ok: false; reason: "no-wallet" };

/// Decides whether the second leg may execute.
///
/// @param recipient  address the bridge actually delivered tx 1's ETH to
///                   (null when this isn't a post-bridge second leg at all)
/// @param connected  EVM address currently connected, i.e. who would sign tx 2
/// @param required   amount tx 2 wants to spend
/// @param available  connected wallet's actual native balance
export function checkSecondHop(
  recipient: string | null | undefined,
  connected: string | null | undefined,
  required: bigint,
  available: bigint
): SecondHopBlock {
  // Not a post-bridge second leg — an ordinary same-chain swap is none of
  // this function's business.
  if (!recipient) return { ok: true };

  if (!connected) return { ok: false, reason: "no-wallet" };

  if (recipient.toLowerCase() !== connected.toLowerCase()) {
    return { ok: false, reason: "wallet-mismatch", recipient, connected };
  }

  // Right wallet, but the funds still aren't there — the bridge can deliver
  // less than quoted, or simply not have settled yet. Spending anyway would
  // reach for the wallet's own unrelated ETH, which is the same class of
  // mistake as the mismatch above.
  if (required > available) {
    return { ok: false, reason: "insufficient-balance", required, available };
  }

  return { ok: true };
}

/// Human-readable explanation for a blocked second leg. Deliberately names
/// the two addresses — the whole failure mode is the user not realising
/// which wallet holds the bridged funds.
export function describeSecondHopBlock(block: SecondHopBlock): string | null {
  if (block.ok) return null;
  switch (block.reason) {
    case "no-wallet":
      return "Connect the wallet that received the bridged ETH to finish this swap.";
    case "wallet-mismatch":
      return `The bridged ETH landed in ${short(block.recipient)}, but ${short(
        block.connected
      )} is connected now. Switch back to ${short(
        block.recipient
      )} to finish this swap — otherwise you'd be swapping that wallet's own ETH, not the funds you just bridged.`;
    case "insufficient-balance":
      return "The bridged ETH hasn't arrived in this wallet yet. Wait for the bridge to settle, then try again — swapping now would spend this wallet's own ETH instead.";
  }
}

function short(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}
