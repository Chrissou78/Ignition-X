"use client";
// components/CopyableAddress.tsx — small shared "copy this address" icon
// button, used anywhere a wallet address is displayed (trades, holders,
// etc.) instead of each table re-implementing its own clipboard handler.
import { useState } from "react";
import { Copy, Check } from "lucide-react";

export function CopyIconButton({ value, title = "Copy address" }: { value: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      title={title}
      className="inline-flex items-center text-muted hover:text-chrome transition-colors"
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}
    </button>
  );
}
