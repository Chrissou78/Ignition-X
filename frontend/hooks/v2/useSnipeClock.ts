"use client";

import { useEffect, useState } from "react";
import { usePublicClient } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { snipeWindowAt, SNIPE_WINDOW_SECONDS } from "@/lib/v2/tokenPage";

// How long after the launch (by the browser clock) the page keeps watching chain time. Generous, so a browser
// clock a few seconds off the chain's still catches the window; after it nothing is polled at all.
const WATCH_MARGIN_MS = 15_000;
const BLOCK_POLL_MS = 500;

// The snipe window by chain time: the latest block's timestamp, polled only while a launch is young and stopped
// for good once a block is past the window. The hook taxes by block.timestamp, which the browser clock can be
// seconds away from, so the warning follows the chain.
export function useSnipeClock(launchTimestamp: string, chainId: number) {
  const launchMs = new Date(launchTimestamp).getTime();
  const launchSec = Math.floor(launchMs / 1000);
  // Decided once at mount: a launch already older than the margin never starts a poll.
  const [watching, setWatching] = useState(() => Date.now() < launchMs + WATCH_MARGIN_MS);
  const client = usePublicClient({ chainId });

  const { data: blockTs } = useQuery({
    queryKey: ["v2-chain-time", chainId],
    enabled: watching && !!client,
    refetchInterval: watching ? BLOCK_POLL_MS : false,
    queryFn: async () => Number((await client!.getBlock({ blockTag: "latest" })).timestamp),
  });

  // Stop once the chain is past the window, or once the browser clock says the margin is over (in case the
  // RPC never answers).
  useEffect(() => {
    if (blockTs !== undefined && blockTs >= launchSec + SNIPE_WINDOW_SECONDS) setWatching(false);
  }, [blockTs, launchSec]);
  useEffect(() => {
    if (!watching) return;
    const t = setTimeout(() => setWatching(false), Math.max(0, launchMs + WATCH_MARGIN_MS - Date.now()));
    return () => clearTimeout(t);
  }, [watching, launchMs]);

  const window = watching && blockTs !== undefined ? snipeWindowAt(launchTimestamp, blockTs * 1000) : null;
  return { window, blockTimestamp: blockTs, watching };
}
