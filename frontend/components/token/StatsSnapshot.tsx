"use client";

// One-click shareable card of the wallet stats.
//
// This DRAWS the card rather than capturing the DOM. Screen-capturing the
// panel would have meant a dependency (html2canvas and friends), and it
// reproduces whatever happens to be on screen — a filter chip, a truncated
// column, a half-scrolled row. Drawing it means the output is deliberate,
// identical every time, sized for a chat window rather than for whatever
// width the browser happened to be, and readable when someone pastes it into
// Telegram at thumbnail size.
//
// Clipboard first, download second: the thing people actually want is to
// paste it straight into a chat. Not every browser allows writing an image to
// the clipboard, so a failure there saves a PNG instead rather than doing
// nothing.
import { useCallback, useState } from "react";
import { Camera, Check } from "lucide-react";

const C = {
  bg: "#05130C",
  panel: "#0D1F16",
  line: "#28523C",
  green: "#66A983",
  greenLite: "#8FD4A8",
  cream: "#F1F7F3",
  muted: "#8D9D92",
  down: "#FF5A6E",
};

export interface SnapshotStat {
  label: string;
  value: string;
  /** Small line under the value — the ETH equivalent, the unit, a note. */
  sub?: string;
  tone?: "up" | "down" | "neutral";
}

export interface SnapshotData {
  symbol: string;
  wallet: string;
  /** "12 buys · 1 sell", already phrased by the caller. */
  activity: string;
  money: SnapshotStat[];
  quantities: SnapshotStat[];
}

const W = 1000;
const H = 560;
/** Drawn at 2x so it stays sharp when a chat client scales it back up. */
const SCALE = 2;

function drawCard(d: SnapshotData): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const g = canvas.getContext("2d")!;
  g.scale(SCALE, SCALE);

  // Canvas cannot rely on the app's webfont being loaded, so this uses a
  // system stack. It is a deliberate difference from the page, not an
  // oversight — a card that silently falls back to Times is worse.
  const sans = (size: number, weight = 400) =>
    `${weight} ${size}px "Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif`;
  const mono = (size: number, weight = 700) =>
    `${weight} ${size}px "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace`;

  g.fillStyle = C.bg;
  g.fillRect(0, 0, W, H);

  // A soft wash so it does not read as a flat rectangle.
  const wash = g.createRadialGradient(W * 0.5, -80, 0, W * 0.5, -80, 620);
  wash.addColorStop(0, "rgba(102,169,131,0.16)");
  wash.addColorStop(1, "rgba(102,169,131,0)");
  g.fillStyle = wash;
  g.fillRect(0, 0, W, H);

  // --- header -------------------------------------------------------------
  g.fillStyle = C.green;
  g.font = sans(13, 700);
  g.letterSpacing = "3px";
  g.fillText("HOODXCHANGE", 44, 56);
  g.letterSpacing = "0px";

  g.fillStyle = C.cream;
  g.font = sans(40, 800);
  g.fillText(`$${d.symbol}`, 44, 108);

  g.fillStyle = C.muted;
  g.font = mono(15, 400);
  g.fillText(shortWallet(d.wallet), 44, 140);

  g.font = sans(15, 600);
  g.fillStyle = C.greenLite;
  g.fillText(d.activity, 44, 168);

  g.strokeStyle = C.line;
  g.lineWidth = 1;
  line(g, 44, 192, W - 44, 192);

  // --- two rows of three ---------------------------------------------------
  const colW = (W - 88) / 3;
  d.money.forEach((s, i) => drawStat(g, s, 44 + i * colW, 232, colW, sans, mono));
  line(g, 44, 348, W - 44, 348);
  d.quantities.forEach((s, i) => drawStat(g, s, 44 + i * colW, 388, colW, sans, mono));

  // --- footer -------------------------------------------------------------
  line(g, 44, 486, W - 44, 486);
  g.fillStyle = C.muted;
  g.font = sans(13, 400);
  g.fillText(
    // Dated because the numbers move: a card with no timestamp gets reshared
    // a week later as though it were current.
    new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }),
    44,
    516
  );
  g.textAlign = "right";
  g.fillStyle = C.green;
  g.font = sans(13, 700);
  g.fillText("hoodxchange.com", W - 44, 516);
  g.textAlign = "left";

  return canvas;
}

function drawStat(
  g: CanvasRenderingContext2D,
  s: SnapshotStat,
  x: number,
  y: number,
  colW: number,
  sans: (n: number, w?: number) => string,
  mono: (n: number, w?: number) => string
) {
  g.fillStyle = C.muted;
  g.font = sans(13, 600);
  g.fillText(s.label.toUpperCase(), x, y);

  g.fillStyle = s.tone === "down" ? C.down : s.tone === "up" ? C.greenLite : C.cream;
  // Long token quantities would otherwise run into the next column, so the
  // value shrinks to fit rather than overlapping its neighbour.
  g.font = mono(34, 700);
  let size = 34;
  while (g.measureText(s.value).width > colW - 24 && size > 18) {
    size -= 2;
    g.font = mono(size, 700);
  }
  g.fillText(s.value, x, y + 42);

  if (s.sub) {
    g.fillStyle = C.muted;
    g.font = mono(14, 400);
    g.fillText(s.sub, x, y + 68);
  }
}

function line(g: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
}

function shortWallet(w: string): string {
  return w && w.length > 14 ? `${w.slice(0, 8)}…${w.slice(-6)}` : w;
}

export function StatsSnapshotButton({ data }: { data: SnapshotData }) {
  const [state, setState] = useState<"idle" | "copied" | "saved" | "error">("idle");

  const take = useCallback(async () => {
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
        a.download = `${data.symbol}-${shortWallet(data.wallet).replace(/…/g, "-")}.png`;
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
      title="Copy these stats as an image — falls back to downloading a PNG"
      className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border border-line text-muted hover:text-green hover:border-green transition-colors"
    >
      {state === "idle" || state === "error" ? <Camera size={12} /> : <Check size={12} className="text-green" />}
      {state === "copied"
        ? "Copied"
        : state === "saved"
          ? "Saved"
          : state === "error"
            ? "Failed"
            : "Snapshot"}
    </button>
  );
}
