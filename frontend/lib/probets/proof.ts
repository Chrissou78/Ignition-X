// Reading on-chain proof out of a transaction receipt. SERVER ONLY (viem).
//
// The operator console asks a human to type amounts and hashes after making a
// transfer or a swap by hand. These helpers let the API routes check what the
// chain actually says before the ledger is touched, so a typo or a wrong hash
// cannot credit or close more than really happened.
import { decodeEventLog, parseAbi } from "viem";

// Written "address indexed from" — the form abitype accepts. ("indexed address
// from" throws at import time, which would take the whole route down.)
const TRANSFER_ABI = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const WETH_WITHDRAWAL_ABI = parseAbi(["event Withdrawal(address indexed src, uint256 wad)"]);

export interface LogLike {
  address: string;
  data: `0x${string}`;
  topics: readonly `0x${string}`[] | `0x${string}`[];
}

/** ETH to whole gwei, as an integer, so amounts compare exactly. */
export function toGwei(eth: number): bigint {
  return BigInt(Math.round(eth * 1e9));
}

/** The ERC-20 Transfer events one token contract emitted in a receipt. */
export function transfersOf(logs: readonly LogLike[], token: string): { from: string; to: string; value: bigint }[] {
  const out: { from: string; to: string; value: bigint }[] = [];
  for (const log of logs ?? []) {
    if (log.address?.toLowerCase() !== token.toLowerCase()) continue;
    try {
      const d = decodeEventLog({ abi: TRANSFER_ABI, data: log.data, topics: log.topics as any });
      const a = d.args as { from: string; to: string; value: bigint };
      out.push({ from: a.from.toLowerCase(), to: a.to.toLowerCase(), value: a.value });
    } catch {
      // Not a Transfer (an Approval, say): not ours to read.
    }
  }
  return out;
}

/** True when `token` moved something out of `from` in this receipt. */
export function tokenSoldFrom(logs: readonly LogLike[], token: string, from: string): boolean {
  return transfersOf(logs, token).some((t) => t.from === from.toLowerCase() && t.value > 0n);
}

/**
 * The ETH, in wei, that a swap brought into `recipient`: WETH transferred to
 * it, plus the WETH a router unwrapped in the same transaction to pay native
 * ETH out (the transaction is sent by the recipient, so that is where the
 * router's payout goes).
 *
 * An unwrap by the recipient itself is left out: those WETH were already
 * counted when they arrived as a Transfer, and unwrapping moves no new value.
 * That can only lower the figure, never inflate it.
 */
export function ethInflowWei(logs: readonly LogLike[], weth: string, recipient: string): bigint {
  const me = recipient.toLowerCase();
  let total = 0n;
  for (const t of transfersOf(logs, weth)) if (t.to === me) total += t.value;
  for (const log of logs ?? []) {
    if (log.address?.toLowerCase() !== weth.toLowerCase()) continue;
    try {
      const d = decodeEventLog({ abi: WETH_WITHDRAWAL_ABI, data: log.data, topics: log.topics as any });
      const a = d.args as { src: string; wad: bigint };
      if (a.src.toLowerCase() !== me) total += a.wad;
    } catch {
      // Not a Withdrawal.
    }
  }
  return total;
}
