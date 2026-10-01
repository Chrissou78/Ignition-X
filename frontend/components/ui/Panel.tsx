export function Panel({
  children,
  className = "",
  href,
}: {
  children: React.ReactNode;
  className?: string;
  href?: string;
}) {
  const base =
    "bg-grad-panel border border-line rounded-panel p-6 transition-all duration-300 hover:-translate-y-1 hover:border-silver hover:shadow-goldGlow";

  if (href) {
    return (
      <a href={href} className={`${base} ${className} block`}>
        {children}
      </a>
    );
  }
  return <div className={`${base} ${className}`}>{children}</div>;
}
