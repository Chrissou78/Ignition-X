"use client";

import { useEffect } from "react";
import { isStaleBuildError, reloadOnStaleBuild } from "@/lib/staleBuild";

// Temporary diagnostic boundary — Next.js's default error UI is just
// "Application error: a client-side exception has occurred", which is
// useless for tracking down a crash inside Telegram's webview (no easy
// remote devtools there). This surfaces the real message/stack directly on
// screen instead, so reproducing the bug is enough to read it off. Revert
// once the underlying Telegram/wallet-connect crash is actually fixed —
// this is not something end users should ever see.
export default function SwapError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // A tab left open across a deploy: reload into the new build rather than show this (lib/staleBuild.ts).
  useEffect(() => {
    reloadOnStaleBuild(error);
  }, [error]);
  if (isStaleBuildError(error)) return <div className="min-h-screen bg-bg" />;
  return (
    <div className="min-h-screen bg-bg text-cream p-4 font-mono text-xs whitespace-pre-wrap break-words">
      <p className="text-red-400 font-bold mb-2">Swap page crashed — debug info below:</p>
      <p className="mb-2">
        <span className="text-muted">message:</span> {error.message}
      </p>
      {error.digest && (
        <p className="mb-2">
          <span className="text-muted">digest:</span> {error.digest}
        </p>
      )}
      <p className="mb-4">
        <span className="text-muted">stack:</span>
        {"\n"}
        {error.stack}
      </p>
      <button
        onClick={reset}
        className="px-4 py-2 rounded-lg border border-silver text-chrome"
      >
        Try again
      </button>
    </div>
  );
}
