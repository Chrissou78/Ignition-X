import Link from "next/link";

interface ButtonProps {
  children: React.ReactNode;
  href?: string;
  onClick?: () => void;
  variant?: "gold" | "ghost";
  size?: "sm" | "md";
  type?: "button" | "submit";
  disabled?: boolean;
}

export function Button({
  children,
  href,
  onClick,
  variant = "gold",
  size = "md",
  type = "button",
  disabled = false,
}: ButtonProps) {
  const base =
    "inline-flex items-center justify-center gap-2 font-bold rounded-full transition-transform duration-200 whitespace-nowrap hover:-translate-y-0.5";
  const sizing = size === "sm" ? "px-4 py-2 text-sm" : "px-6 py-3 text-base";
  const variantClass =
    variant === "gold"
      ? "bg-grad-gold text-[#26180a] shadow-goldGlow"
      : "bg-white/5 text-cream border border-line backdrop-blur hover:border-gold hover:text-gold-lite";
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
