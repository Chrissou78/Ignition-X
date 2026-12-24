"use client";

import { useEffect } from "react";
import { isStaleBuildError, reloadOnStaleBuild } from "@/lib/staleBuild";

// Temporary diagnostic boundary — same reasoning as
// app/[chain]/swap/error.tsx, but for crashes that escape the segment-level
// boundary entirely (root layout/providers, hydration). Next.js only
// invokes global-error.tsx for those, and it must render its own <html>/
// <body> since it replaces the whole root layout when it fires. Revert once
// the underlying Telegram/wallet-connect crash is actually fixed — this is
// not something end users should ever see.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // A tab left open across a deploy: reload into the new build rather than show this (lib/staleBuild.ts).
  useEffect(() => {
    reloadOnStaleBuild(error);
  }, [error]);
  if (isStaleBuildError(error)) return <html lang="en"><body style={{ background: "#0A0D11" }} /></html>;
  return (
    <html lang="en">
      <body>
        <div
          style={{
            minHeight: "100vh",
            background: "#0A0D11",
            color: "#E6EAED",
            padding: "16px",
            fontFamily: "monospace",
            fontSize: "12px",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          <p style={{ color: "#f87171", fontWeight: "bold", marginBottom: "8px" }}>
            Global crash — debug info below:
          </p>
          <p style={{ marginBottom: "8px" }}>
            <span style={{ opacity: 0.6 }}>message:</span> {error.message}
          </p>
          {error.digest && (
            <p style={{ marginBottom: "8px" }}>
              <span style={{ opacity: 0.6 }}>digest:</span> {error.digest}
            </p>
          )}
          <p style={{ marginBottom: "16px" }}>
            <span style={{ opacity: 0.6 }}>stack:</span>
            {"\n"}
            {error.stack}
          </p>
          <button
            onClick={reset}
            style={{
              padding: "8px 16px",
              borderRadius: "8px",
              border: "1px solid #C9D0D6",
              color: "#E3E8EC",
              background: "transparent",
            }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
