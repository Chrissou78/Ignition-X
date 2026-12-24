// Server-side check that a wallet signed a message, shared by /api/chat/send and /api/save-metadata.
//
// viem's publicClient.verifyMessage defaults to mode "auto", which makes an ERC-6492 eth_call on every call. If the
// routes used it directly, anyone could drain the server's RPC by posting random signatures. So this works in
// this order, cheapest first:
//
//   1. A 65-byte ECDSA signature is checked locally (recoverMessageAddress, no network). If it recovers to the
//      wallet, accepted. This covers every ordinary (EOA) wallet at no RPC cost.
//   2. Anything else may be a smart-contract wallet (ERC-1271 / ERC-6492), which only the chain can judge. A 65-byte
//      signature that did not recover is only sent to the chain if the wallet has contract code (getCode, cached).
//      A signature that is not 65 bytes goes to the chain directly.
//   3. Every call to the chain is charged against ONE global budget (CHAIN_CALLS_PER_WINDOW a minute across all
//      requests and both routes). Over budget the answer is "busy" and the route returns 429.
import {
  createPublicClient,
  http,
  isAddressEqual,
  isHex,
  recoverMessageAddress,
  size,
  type Address,
  type Hex,
} from "viem";
import { toViemChain, serverRpcUrl, type ChainUiConfig } from "@/config/chains";

export type WalletSignatureResult =
  | "valid"
  | "invalid"
  /** The global chain-call budget is spent; try again shortly. */
  | "busy"
  /** The chain could not be reached, so the signature could not be judged. */
  | "unavailable";

/** Chain calls (getCode and verifyMessage each count one) allowed per minute across all requests. */
export const CHAIN_CALLS_PER_WINDOW = 30;
const WINDOW_MS = 60_000;
const CODE_CACHE_MS = 5 * 60_000;
const MAX_CODE_CACHE = 5_000;
const MAX_SIGNATURE_HEX_LEN = 16 * 1024;

// Kept on globalThis: Next may load this module once per route bundle, and the budget must be one number.
type State = {
  budget: { start: number; used: number };
  code: Map<string, { hasCode: boolean; at: number }>;
};
const g = globalThis as unknown as { __walletSigState?: State };
const state: State = (g.__walletSigState ??= { budget: { start: 0, used: 0 }, code: new Map() });

function takeChainBudget(now: number): boolean {
  const b = state.budget;
  if (now - b.start >= WINDOW_MS) {
    b.start = now;
    b.used = 0;
  }
  if (b.used >= CHAIN_CALLS_PER_WINDOW) return false;
  b.used += 1;
  return true;
}

function isTransportError(err: unknown): boolean {
  const name = (err as { name?: string })?.name ?? "";
  return /HttpRequestError|TimeoutError|WebSocketRequestError|RpcRequestError|InternalRpcError/.test(name);
}

export async function verifyWalletSignature(args: {
  chain: ChainUiConfig;
  address: Address;
  message: string;
  signature: string;
}): Promise<WalletSignatureResult> {
  const { chain, address, message } = args;
  const signature = args.signature;
  if (!isHex(signature) || signature.length > MAX_SIGNATURE_HEX_LEN) return "invalid";
  const now = Date.now();

  const isEcdsa = size(signature as Hex) === 65;
  if (isEcdsa) {
    try {
      const recovered = await recoverMessageAddress({ message, signature: signature as Hex });
      if (isAddressEqual(recovered, address)) return "valid";
    } catch {
      // Not a valid ECDSA signature: it may still be a smart wallet's 65-byte signature, decided below.
    }
  }

  const client = createPublicClient({ chain: toViemChain(chain), transport: http(serverRpcUrl(chain)) });

  if (isEcdsa) {
    // Only a wallet with contract code can sign differently. An address with no code and a signature that does not
    // recover to it is simply wrong, which needs no further chain call.
    const key = `${chain.slug}:${address.toLowerCase()}`;
    let entry = state.code.get(key);
    if (entry && now - entry.at >= CODE_CACHE_MS) entry = undefined;
    if (!entry) {
      if (!takeChainBudget(now)) return "busy";
      try {
        const code = await client.getCode({ address });
        entry = { hasCode: !!code && code !== "0x", at: now };
      } catch (err) {
        return isTransportError(err) ? "unavailable" : "invalid";
      }
      if (state.code.size >= MAX_CODE_CACHE) {
        for (const [k, v] of state.code) if (now - v.at >= CODE_CACHE_MS) state.code.delete(k);
        if (state.code.size >= MAX_CODE_CACHE) state.code.clear();
      }
      state.code.set(key, entry);
    }
    if (!entry.hasCode) return "invalid";
  }

  if (!takeChainBudget(now)) return "busy";
  try {
    const ok = await client.verifyMessage({ address, message, signature: signature as Hex });
    return ok ? "valid" : "invalid";
  } catch (err) {
    return isTransportError(err) ? "unavailable" : "invalid";
  }
}
