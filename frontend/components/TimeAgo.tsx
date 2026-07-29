"use client";

import { useEffect, useState } from "react";

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

// Renders nothing until mounted — SSR and the pre-hydration client render
// both produce the same (empty) output, so there's nothing for React to
// mismatch on. Needed because Date.now() drifts between when the server
// renders and when the client hydrates a moment later (e.g. "5m" becomes
// "6m" mid-hydration), which was throwing React error #418 on every load.
export function TimeAgo({ iso }: { iso: string }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return <>{timeAgo(iso)}</>;
}
