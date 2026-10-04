"use client";
import { useState, useEffect } from "react";

const PRESETS = [0.1, 0.5, 1, 3];

export function useSlippage() {
  const [slippage, setSlippage] = useState(1);
  useEffect(() => {
    const saved = localStorage.getItem("slippage");
    if (saved) setSlippage(Number(saved));
  }, []);
  useEffect(() => { localStorage.setItem("slippage", String(slippage)); }, [slippage]);
  return { slippage, setSlippage };
}

export function SlippageSettings({ slippage, setSlippage }: { slippage: number; setSlippage: (v: number) => void }) {
  const [custom, setCustom] = useState("");
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-muted">Slippage</span>
      {PRESETS.map((p) => (
        <button
          key={p}
          onClick={() => { setSlippage(p); setCustom(""); }}
          className={`px-2 py-1 rounded-full border ${slippage === p ? "border-green text-green-lite" : "border-line text-muted"}`}
        >
          {p}%
        </button>
      ))}
      <input
        className="w-14 bg-transparent border border-line rounded-full px-2 py-1 text-center"
        placeholder="Custom"
        value={custom}
        onChange={(e) => {
          setCustom(e.target.value);
          const v = parseFloat(e.target.value);
          if (!isNaN(v) && v > 0 && v < 50) setSlippage(v);
        }}
      />
    </div>
  );
}
