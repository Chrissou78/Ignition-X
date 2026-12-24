// Where the browser sends Solana JSON-RPC. The paid RPC URL (it carries an API key) lives only in the server env
// var SOLANA_RPC_URL and is reached through this site's own /api/rpc/solana route: a NEXT_PUBLIC_ variable would be
// copied into the JavaScript every visitor downloads, which is how a key leaked before.

/** The HTTP endpoint for @solana/web3.js and LI.FI: the same-origin proxy in the browser, the public RPC elsewhere. */
export function solanaRpcEndpoint(): string {
  if (typeof window === "undefined") return "https://api.mainnet-beta.solana.com";
  return `${window.location.origin}/api/rpc/solana`;
}

/** Subscriptions (transaction confirmation) need a websocket, which the proxy does not carry: the public endpoint
 *  serves them without a key. */
export const SOLANA_WS_ENDPOINT = "wss://api.mainnet-beta.solana.com";
