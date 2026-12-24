"use client";

import { useEffect, useRef } from "react";

interface Ember {
  x: number;
  y: number;
  s: number;
  d: number;
  tw: number;
}

interface Arrow {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface TrailPoint {
  x: number;
  y: number;
  l: number;
}

/// Continuous ambient motion for the hero: rising blue embers (the sparks off the logo's engine flame) plus an
/// occasional arrow that fires across the frame trailing a glowing streak —
/// ported from the original mockup's canvas #fx layer. Purely decorative
/// (pointer-events-none), skipped entirely under prefers-reduced-motion.
export function HeroFX() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const embers: Ember[] = Array.from({ length: 40 }, () => ({
      x: Math.random(),
      y: Math.random(),
      s: Math.random() * 1.5 + 0.4,
      d: Math.random() * 0.45 + 0.12,
      tw: Math.random() * 6,
    }));

    let arrow: Arrow | null = null;
    const trail: TrailPoint[] = [];
    let cooldown = 60;
    let frameId: number;

    const frame = () => {
      ctx.clearRect(0, 0, width, height);

      ctx.fillStyle = "#3AA8FF";
      for (const p of embers) {
        p.y -= p.d / height;
        p.tw += 0.05;
        if (p.y < -0.02) {
          p.y = 1.02;
          p.x = Math.random();
        }
        ctx.globalAlpha = (Math.sin(p.tw) * 0.3 + 0.5) * 0.5;
        ctx.beginPath();
        ctx.arc(p.x * width, p.y * height, p.s, 0, 7);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      if (!arrow) {
        cooldown -= 1;
        if (cooldown <= 0) {
          arrow = { x: width * 0.16, y: height * 0.6, vx: 9, vy: -3.1 };
          cooldown = 190;
        }
      }
      if (arrow) {
        arrow.x += arrow.vx;
        arrow.y += arrow.vy;
        arrow.vy += 0.02;
        trail.push({ x: arrow.x, y: arrow.y, l: 1 });
        if (arrow.x > width * 1.1 || arrow.y > height * 1.1) arrow = null;
      }

      for (let i = trail.length - 1; i >= 0; i--) {
        const t = trail[i];
        t.l -= 0.03;
        if (t.l <= 0) {
          trail.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = t.l * 0.8;
        ctx.fillStyle = t.l > 0.6 ? "#8FDCFF" : "#3AA8FF";
        ctx.beginPath();
        ctx.arc(t.x, t.y, t.l * 2.4, 0, 7);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      if (arrow) {
        const angle = Math.atan2(arrow.vy, arrow.vx);
        ctx.save();
        ctx.translate(arrow.x, arrow.y);
        ctx.rotate(angle);
        ctx.strokeStyle = "#DDF1FF";
        ctx.lineWidth = 3;
        ctx.shadowColor = "#3AA8FF";
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.moveTo(-20, 0);
        ctx.lineTo(12, 0);
        ctx.moveTo(3, -8);
        ctx.lineTo(12, 0);
        ctx.lineTo(3, 8);
        ctx.stroke();
        ctx.restore();
        ctx.shadowBlur = 0;
      }

      frameId = requestAnimationFrame(frame);
    };
    frameId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="absolute inset-0 -z-[5] pointer-events-none w-full h-full" aria-hidden="true" />;
}
