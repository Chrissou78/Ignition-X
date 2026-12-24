// Shared by the chat hook (which asks the wallet to sign) and /api/chat/send (which verifies it).
//
// A chat "session" is one signature that proves the sender controls a wallet for a while, so the wallet is asked once
// per week and not once per message. The server never trusts the wallet the browser names: it only posts as the
// wallet that signed this exact text.

export const CHAT_SESSION_URI = "https://ignition-x.com";
export const CHAT_SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export interface ChatSession {
  /** Unix ms. */
  expires: number;
  signature: `0x${string}`;
}

/** The text the wallet signs. /api/chat/send verifies this exact text. */
export function buildChatSessionMessage(wallet: string, expires: number): string {
  // The URI line binds the signature to this site: a signature made for another site's prompt is not valid here.
  return `Ignition X chat\nURI: ${CHAT_SESSION_URI}\nwallet:${wallet.toLowerCase()}\nexpires:${expires}`;
}
