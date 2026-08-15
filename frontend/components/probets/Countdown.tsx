"use client";

// Live countdown to a market's close.
//
// A parimutuel pool is only fair if everyone can see how long is left to join
// it — the odds on screen keep moving until this hits zero, and a bettor
// deciding whether to wait needs to know how much time that leaves. A static
// timestamp makes people do that arithmetic themselves, and in a different
// timezone than the one they are reading.
import { useEffect, useState } from "react";

export function Countdown({
  target,
  className = "",
  onExpire,
}: {
  target: string | Date;
  className?: string;
  onExpire?: () => void;
}) {
  const targetMs = new Date(target).getTime();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!Number.isFinite(targetMs)) return;
    // Ticks every second regardless of how far off the target is: the last
    // minute is when the seconds matter, and switching cadence mid-countdown
    // is more code than it saves.
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [targetMs]);

  const remaining = targetMs - now;
  const expired = remaining <= 0;

  useEffect(() => {
    if (expired) onExpire?.();
  }, [expired, onExpire]);

  if (!Number.isFinite(targetMs)) return <span className={className}>—</span>;
  if (expired) return <span className={className}>closed</span>;

  return <span className={className}>{format(remaining)}</span>;
}

/** Days are shown only when there are any, and seconds only inside the last
 *  hour — "3d 4h" is what you want a week out, "4:59" is what you want at the
 *  bell, and showing both at once is just noise. */
function format(ms: number): string {
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
