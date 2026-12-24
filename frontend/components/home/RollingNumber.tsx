"use client";
// Shows a formatted value (e.g. "$12.4K") whose digits roll to their new value when it changes, as on Pons.
// Non-digit characters render as they are. Under prefers-reduced-motion the value simply swaps.
import { useEffect, useState } from "react";

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(m.matches);
    const on = () => setReduced(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}

export function RollingNumber({ value, className = "" }: { value: string; className?: string }) {
  const reduced = useReducedMotion();
  if (reduced) return <span className={className}>{value}</span>;
  return (
    // relative: contains the absolutely positioned sr-only text, which otherwise escapes a scrolling parent (the
    // trending strip) and widens the page.
    <span className={`relative inline-flex tabular-nums ${className}`}>
      <span className="sr-only">{value}</span>
      {value.split("").map((ch, i) =>
        /\d/.test(ch) ? (
          <span key={i} aria-hidden className="relative inline-block h-[1em] overflow-hidden leading-none">
            <span
              className="flex flex-col transition-transform duration-500 ease-out"
              style={{ transform: `translateY(-${Number(ch) * 10}%)` }}
            >
              {"0123456789".split("").map((d) => (
                <span key={d} className="h-[1em] leading-none">{d}</span>
              ))}
            </span>
          </span>
        ) : (
          <span key={i} aria-hidden>{ch}</span>
        ),
      )}
    </span>
  );
}
