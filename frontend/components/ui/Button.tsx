import Link from "next/link";

interface ButtonProps {
  children: React.ReactNode;
  href?: string;
  onClick?: () => void;
  variant?: "green" | "gold" | "signal" | "ignite" | "ghost" | "danger";
  size?: "sm" | "md";
  type?: "button" | "submit";
  disabled?: boolean;
}

export function Button({
  children,
  href,
  onClick,
  variant = "green",
  size = "md",
  type = "button",
  disabled = false,
}: ButtonProps) {
  const base =
    "inline-flex items-center justify-center gap-2 font-extrabold rounded-full transition-all duration-200 whitespace-nowrap hover:-translate-y-0.5";
  const sizing = size === "sm" ? "px-4 py-2 text-sm" : "px-6 py-3 text-base";
  const variantClass =
    variant === "green"
      ? // The primary brand button. Named "green" from before the steel pass;
        // it is chrome lit by the logo's blue flame, not green.
        "bg-grad-chrome text-[#06110B] shadow-chromeIgnite hover:brightness-110"
      : variant === "signal"
      ? // The action that executes a trade — the one place a filled button stays green.
        "bg-grad-green text-[#06110B] shadow-greenGlow hover:brightness-110"
      : variant === "ignite"
      ? // The swap page's execute button: the brand blue, so swapping reads as
        // the platform's own action rather than a buy.
        "bg-grad-ignite text-[#04121F] shadow-igniteGlow hover:brightness-110"
      : variant === "gold"
      ? "bg-grad-gold text-[#26180a] shadow-goldGlow hover:brightness-110"
      : variant === "danger"
      ? "bg-gradient-to-b from-down to-[#c8323f] text-white shadow-[0_0_30px_-8px_rgba(255,90,110,0.5)] hover:brightness-110"
      : "bg-white/5 text-cream border border-line backdrop-blur hover:border-silver hover:text-chrome";
  const disabledClass = disabled
    ? "opacity-40 cursor-not-allowed pointer-events-none hover:-translate-y-0 hover:translate-y-0"
    : "";

  const classes = `${base} ${sizing} ${variantClass} ${disabledClass}`;

  if (href) {
    // Links have no native `disabled` attribute — block navigation manually
    // and mark it for assistive tech via aria-disabled.
    return (
      <Link
        href={disabled ? "#" : href}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : undefined}
        onClick={(e) => {
          if (disabled) e.preventDefault();
        }}
        className={classes}
        // Button doesn't know whether `href` targets a feature route that
        // middleware.ts will 308-redirect to a different subdomain (e.g. any
        // feature link on the root domain, or across two feature
        // subdomains) — Next's automatic prefetch can't survive that
        // redirect (the RSC-payload fetch hits CORS on the destination) and
        // logs a scary-looking but harmless error before falling back to a
        // real navigation anyway. Disabling prefetch here skips straight to
        // that fallback, silently.
        prefetch={false}
      >
        {children}
      </Link>
    );
  }

  return (
    <button type={type} onClick={onClick} disabled={disabled} className={classes}>
      {children}
    </button>
  );
}
