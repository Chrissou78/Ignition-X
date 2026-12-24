"use client";

// Wallets that buy without the snipe tax during the first three seconds. Typed as plain text (one address
// per line, or separated by commas or spaces) because the usual source is a paste from a spreadsheet or a
// chat. The factory accepts at most ten, only wallets (not contracts), each once.
import { MAX_WHITELIST, parseWhitelist } from "@/lib/v2/createParams";

export function WhitelistEditor({
  value, onChange, disabled,
}: {
  value: string;
  onChange: (text: string) => void;
  disabled?: boolean;
}) {
  const parsed = parseWhitelist(value);
  const problems = parsed.invalid.length + parsed.duplicates.length;
  const over = parsed.addresses.length > MAX_WHITELIST;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 mb-1">
        <label className="text-sm text-muted">Whitelist (optional)</label>
        <span className={`text-xs font-mono ${over || problems > 0 ? "text-red-400" : "text-muted"}`}>
          {parsed.addresses.length} / {MAX_WHITELIST}
        </span>
      </div>
      <textarea
        className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-xs font-mono outline-none focus:border-silver transition-colors min-h-[84px] disabled:opacity-60"
        placeholder={"0x…\n0x…"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        spellCheck={false}
        aria-label="Whitelisted wallets"
      />
      {parsed.invalid.length > 0 && (
        <p className="text-xs text-red-400 mt-1 break-all">Not a wallet address: {parsed.invalid.join(", ")}</p>
      )}
      {parsed.duplicates.length > 0 && (
        <p className="text-xs text-red-400 mt-1 break-all">Listed more than once: {parsed.duplicates.join(", ")}</p>
      )}
      {/* Said next to the field because it is the part a creator is most likely to get wrong: the list is on
          chain from the launch block, so anyone can read it, and a listed wallet can be used to buy for others. */}
      <p className="text-[11px] text-muted leading-relaxed mt-2">
        Whitelisted wallets are public and can buy for others. They skip the snipe tax, so list only wallets you trust.
        Your own first buy is always exempt.
      </p>
    </div>
  );
}
