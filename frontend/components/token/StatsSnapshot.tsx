"use client";

// One-click shareable card for any block of stats.
//
// This DRAWS the card rather than capturing the DOM. Screen-capturing would
// have meant a dependency (html2canvas and friends), and it reproduces
// whatever happens to be on screen — a filter chip, a half-scrolled row, a
// loading skeleton, whatever width the window happened to be. Drawing it means
// the output is deliberate, identical every time, and sized for a chat window
// rather than for a browser.
//
// Clipboard first, download second: the thing people actually want is to paste
// it straight into a chat. Not every browser allows writing an image to the
// clipboard, so a failure there saves a PNG instead of doing nothing.
import { useCallback, useState } from "react";
import { Camera, Check } from "lucide-react";

const C = {
  bg: "#12161B",
  line: "#2A3138",
  // Brand accent (the logo's blue) for the note line; green only for "up".
  igniteLite: "#8FDCFF",
  greenLite: "#8FF5BA",
  cream: "#E6EAED",
  silver: "#C9D0D6",
  muted: "#8B949C",
  down: "#FF5A6E",
};

export interface SnapshotStat {
  label: string;
  /** Already formatted — this component never decides how a number reads. */
  value: string;
  /** Small line under the value: an ETH equivalent, a unit, a note. */
  sub?: string;
  tone?: "up" | "down" | "neutral";
}

export interface SnapshotData {
  /** Small spaced line at the top. Defaults to the platform name. */
  eyebrow?: string;
  /** The headline. Shrinks to fit, so a long one is safe. */
  title: string;
  /** Monospace line under the title — a wallet, an address, a period. */
  subtitle?: string;
  /** Green line under that — activity counts, a date range. */
  note?: string;
  /** One array per row. Up to three per row; rows may be uneven. */
  rows: SnapshotStat[][];
  /** Used for the download filename when the clipboard is unavailable. */
  filename?: string;
}

const W = 1000;
const PAD = 44;
const ROW_H = 156;
/** Drawn at 2x so it stays sharp when a chat client scales it back up. */
const SCALE = 2;

const sans = (size: number, weight = 400) =>
  `${weight} ${size}px "Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif`;
const mono = (size: number, weight = 700) =>
  `${weight} ${size}px "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace`;

/** Sets the largest font at or below `start` whose text fits `maxW`. */
function fitFont(
  g: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  start: number,
  min: number,
  font: (n: number, w?: number) => string,
  weight: number
): void {
  let size = start;
  g.font = font(size, weight);
  while (g.measureText(text).width > maxW && size > min) {
    size -= 2;
    g.font = font(size, weight);
  }
}

function drawCard(d: SnapshotData): HTMLCanvasElement {
  const headerH = 200;
  const footerH = 74;
  const H = headerH + d.rows.length * ROW_H + footerH;

  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const g = canvas.getContext("2d")!;
  g.scale(SCALE, SCALE);

  g.fillStyle = C.bg;
  g.fillRect(0, 0, W, H);

  // A soft wash so it does not read as a flat rectangle.
  const wash = g.createRadialGradient(W * 0.5, -80, 0, W * 0.5, -80, 620);
  wash.addColorStop(0, "rgba(201,208,214,0.12)");
  wash.addColorStop(1, "rgba(201,208,214,0)");
  g.fillStyle = wash;
  g.fillRect(0, 0, W, H);

  // --- header -------------------------------------------------------------
  g.fillStyle = C.silver;
  g.font = sans(13, 700);
  g.letterSpacing = "3px";
  g.fillText((d.eyebrow ?? "HOODXCHANGE").toUpperCase(), PAD, 56);
  g.letterSpacing = "0px";

  g.fillStyle = C.cream;
  // Titles range from "$STAG" to "The numbers on Robinhood Testnet", so the
  // size is chosen from the string rather than fixed.
  fitFont(g, d.title, W - PAD * 2, 40, 22, sans, 800);
  g.fillText(d.title, PAD, 108);

  let y = 140;
  if (d.subtitle) {
    g.fillStyle = C.muted;
    g.font = mono(15, 400);
    g.fillText(d.subtitle, PAD, y);
    y += 28;
  }
  if (d.note) {
    g.fillStyle = C.igniteLite;
    g.font = sans(15, 600);
    g.fillText(d.note, PAD, y);
  }

  g.strokeStyle = C.line;
  g.lineWidth = 1;
  line(g, PAD, headerH - 8, W - PAD, headerH - 8);

  // --- rows ---------------------------------------------------------------
  const colW = (W - PAD * 2) / 3;
  d.rows.forEach((row, r) => {
    const top = headerH + 32 + r * ROW_H;
    row.slice(0, 3).forEach((s, i) => drawStat(g, s, PAD + i * colW, top, colW));
    if (r < d.rows.length - 1) line(g, PAD, top + 116, W - PAD, top + 116);
  });

  // --- footer -------------------------------------------------------------
  const fy = H - footerH + 30;
  line(g, PAD, fy - 30, W - PAD, fy - 30);
  g.fillStyle = C.muted;
  g.font = sans(13, 400);
  // Dated because the numbers move: a card with no timestamp gets reshared a
  // week later as though it were current.
  g.fillText(new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }), PAD, fy);
  g.textAlign = "right";
  g.fillStyle = C.silver;
  g.font = sans(13, 700);
  g.fillText("hoodxchange.com", W - PAD, fy);
  g.textAlign = "left";

  return canvas;
}

function drawStat(g: CanvasRenderingContext2D, s: SnapshotStat, x: number, y: number, colW: number) {
  g.fillStyle = C.muted;
  g.font = sans(13, 600);
  g.fillText(s.label.toUpperCase(), x, y);

  g.fillStyle = s.tone === "down" ? C.down : s.tone === "up" ? C.greenLite : C.cream;
  // Eight-figure token quantities would otherwise run into the next column.
  fitFont(g, s.value, colW - 24, 34, 18, mono, 700);
  g.fillText(s.value, x, y + 42);

  if (s.sub) {
    g.fillStyle = C.muted;
    fitFont(g, s.sub, colW - 24, 14, 10, mono, 400);
    g.fillText(s.sub, x, y + 68);
  }
}

function line(g: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
}

export function shortWallet(w: string): string {
  return w && w.length > 14 ? `${w.slice(0, 8)}…${w.slice(-6)}` : w;
}

export function StatsSnapshotButton({
  data,
  label = "Snapshot",
  disabled,
}: {
  data: SnapshotData | null;
  label?: string;
  /** Set while the numbers are still loading — a card of skeletons is worse
   *  than no card at all. */
  disabled?: boolean;
}) {
  const [state, setState] = useState<"idle" | "copied" | "saved" | "error">("idle");

  const take = useCallback(async () => {
    if (!data) return;
    try {
      const canvas = drawCard(data);
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (!blob) throw new Error("could not encode");

      // Firefox and Safari have historically refused image writes; the catch
      // is the point, not a formality.
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        setState("copied");
      } catch {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${(data.filename ?? "hoodxchange-stats").replace(/[^a-zA-Z0-9._-]+/g, "-")}.png`;
        a.click();
        URL.revokeObjectURL(url);
        setState("saved");
      }
    } catch {
      setState("error");
    }
    setTimeout(() => setState("idle"), 2200);
  }, [data]);

  return (
    <button
      type="button"
      onClick={take}
      disabled={disabled || !data}
      title="Copy these stats as an image — falls back to downloading a PNG"
      className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border border-line text-muted hover:text-chrome hover:border-silver transition-colors disabled:opacity-40 disabled:pointer-events-none"
    >
      {state === "idle" || state === "error" ? <Camera size={12} /> : <Check size={12} className="text-green" />}
      {state === "copied" ? "Copied" : state === "saved" ? "Saved" : state === "error" ? "Failed" : label}
    </button>
  );
}
