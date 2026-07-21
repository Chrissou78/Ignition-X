"use client";

import { useEffect, useRef, useState } from "react";

/// Fades + slides content into place — either the first time it scrolls into
/// view (mode="scroll", the React equivalent of the mockup's `.reveal` /
/// `.reveal.in` pattern), or right after mount (mode="mount", for above-the-
/// fold hero content that should animate in immediately). Built on a CSS
/// transition triggered by a state flip rather than a `@keyframes` timeline —
/// deliberately, since the latter was observed to stall mid-animation in at
/// least one automated browser context.
export function Reveal({
  children,
  className = "",
  delayMs = 0,
  mode = "scroll",
  style,
}: {
  children: React.ReactNode;
  className?: string;
  delayMs?: number;
  mode?: "scroll" | "mount";
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (mode === "mount") {
      // setTimeout rather than requestAnimationFrame — rAF is suspended
      // entirely on hidden/backgrounded tabs in most browsers, which would
      // silently skip the entrance animation for anyone opening the site in
      // a background tab and switching to it later.
      const t = setTimeout(() => setVisible(true), 10);
      return () => clearTimeout(t);
    }

    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          io.unobserve(el);
        }
      },
      { threshold: 0.15 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [mode]);

  return (
    <div
      ref={ref}
      className={`transition-all duration-700 ease-out ${visible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-6"} ${className}`}
      style={{ ...style, transitionDelay: visible ? `${delayMs}ms` : "0ms" }}
    >
      {children}
    </div>
  );
}
