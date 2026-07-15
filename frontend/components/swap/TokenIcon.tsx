"use client";

import { useState, useEffect } from "react";
import { TokenListEntry } from "@/hooks/useTokenList";

export function TokenIcon({ token, size = 20 }: { token: TokenListEntry | null | undefined; size?: number }) {
  const [errored, setErrored] = useState(false);

  // Reset the error flag whenever the underlying token changes, so a previous
  // load failure doesn't stick around and hide a perfectly good logo for a new token.
  useEffect(() => {
    setErrored(false);
  }, [token?.address]);

  const src = !errored && token?.logoURI ? token.logoURI : "/token-fallback.svg";

  return (
    <img
      src={src}
      onError={() => setErrored(true)}
      className="rounded-full bg-bg-2 object-cover shrink-0"
      style={{ width: size, height: size }}
      alt={token?.symbol ?? "token"}
    />
  );
}
