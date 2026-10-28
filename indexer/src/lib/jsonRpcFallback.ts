// A second JSON-RPC endpoint that answers when the main RPC refuses (403/429) and during the pause after a refusal
// (see rpcTransport.ts). The main RPC stays the public one; this only carries the requests it turns away, so a
// rate-limit no longer stops indexing. The URL comes from the server's environment only (RPC_FALLBACK_URL_<chainId>),
// never from the code, since such URLs carry a key.

type Fetch = typeof fetch;

export function createJsonRpcFallback(url: string, fetchFn: Fetch = fetch, timeoutMs = 60_000) {
  return async function answer(body: unknown, signal?: AbortSignal | null): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    // A refusal or server error from the fallback is not an answer: the caller then reports the main RPC's refusal.
    // The URL is never put in the message, since it carries a key.
    if (!res.ok) throw new Error(`fallback RPC answered HTTP ${res.status}`);
    return res.json();
  };
}

/** The answer of the first fallback that can give one; throws the last error when none can. */
export function chainFallbacks(...answers: ((body: unknown, signal?: AbortSignal | null) => Promise<unknown>)[]) {
  return async function answer(body: unknown, signal?: AbortSignal | null): Promise<unknown> {
    let last: unknown = new Error("no fallback configured");
    for (const a of answers) {
      try {
        return await a(body, signal);
      } catch (err) {
        last = err;
      }
    }
    throw last;
  };
}
