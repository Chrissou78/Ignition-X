// components/icons/BrandIcons.tsx
// Small brand-mark icons lucide-react doesn't ship (it dropped brand logos
// in favor of generic shapes) — hand-embedded inline SVGs instead of a new
// npm dependency (react-icons/simple-icons), since neither node nor npm is
// available in this environment to verify a new package's exports resolve
// before it's deployed. Sized/styled like lucide icons (size prop,
// currentColor) so they drop into the same spots.
interface IconProps {
  size?: number;
  className?: string;
}

export function XIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function TelegramIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M21.05 3.79c-.31-.25-.76-.29-1.34-.1-.6.19-16.02 6.4-16.85 6.74-.44.17-1.4.58-1.31 1.39.07.6.71.85 1.5 1.11l4.09 1.33c.27.85 1.24 3.95 1.46 4.63.14.44.36 1.02.75 1.14.34.13.68 0 .9-.14.28-.18 2.14-1.44 3.05-2.06l4.1 3.11c.34.26.63.4.9.4.19 0 .38-.07.55-.2.34-.26.44-.71.47-.94.13-.94 1.9-13.09 2.02-14.16.02-.15.03-.34-.02-.5a.9.9 0 0 0-.28-.71zM9.6 14.9l-.71 3.24-1.31-4.34 10.6-7.32z" />
    </svg>
  );
}

export function DiscordIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M20.32 5.36a19.8 19.8 0 0 0-4.9-1.52.07.07 0 0 0-.08.04c-.21.38-.45.87-.61 1.26a18.3 18.3 0 0 0-5.46 0 12.6 12.6 0 0 0-.63-1.26.08.08 0 0 0-.08-.04c-1.7.29-3.36.8-4.9 1.52a.07.07 0 0 0-.03.03C.5 9.32-.3 13.15.09 16.94a.09.09 0 0 0 .03.06 20 20 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.29 1.22-1.99a.07.07 0 0 0-.04-.11 13 13 0 0 1-1.87-.9.08.08 0 0 1-.01-.13c.13-.09.25-.19.37-.28a.08.08 0 0 1 .08-.01c3.93 1.8 8.18 1.8 12.07 0a.08.08 0 0 1 .08.01c.12.1.24.19.37.29a.08.08 0 0 1-.01.13c-.6.35-1.22.65-1.87.89a.07.07 0 0 0-.04.11c.36.7.77 1.36 1.22 1.99a.08.08 0 0 0 .08.03 19.9 19.9 0 0 0 6-3.03.08.08 0 0 0 .03-.06c.48-4.38-.61-8.18-2.6-11.55a.06.06 0 0 0-.03-.03zM8.02 14.65c-1.18 0-2.16-1.08-2.16-2.42s.96-2.42 2.16-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.34-.96 2.42-2.16 2.42zm7.97 0c-1.18 0-2.16-1.08-2.16-2.42s.96-2.42 2.16-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.34-.95 2.42-2.16 2.42z" />
    </svg>
  );
}

export function MetaMaskIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <path d="M20.5 2.5 13 8l1.4-3.3 6.1-2.2Z" fill="#E2761B" stroke="#E2761B" strokeWidth="0.3" strokeLinejoin="round" />
      <path d="M3.5 2.5 10.9 8 9.6 4.7 3.5 2.5Z" fill="#E4761B" stroke="#E4761B" strokeWidth="0.3" strokeLinejoin="round" />
      <path d="M17.7 15.9 15.6 19l4.5 1.2 1.3-4.2-3.7-.1Z" fill="#E4761B" stroke="#E4761B" strokeWidth="0.3" strokeLinejoin="round" />
      <path d="M2.6 16.1 3.9 20.2 8.4 19l-2.1-3.1-3.7.2Z" fill="#E4761B" stroke="#E4761B" strokeWidth="0.3" strokeLinejoin="round" />
      <path d="m8.2 10.6-1.2 1.9 4.4.2-.1-4.8-3.1 2.7Z" fill="#E4761B" stroke="#E4761B" strokeWidth="0.3" strokeLinejoin="round" />
      <path d="m15.8 10.6-3.2-2.7-.1 4.8 4.4-.2-1.1-1.9Z" fill="#E4761B" stroke="#E4761B" strokeWidth="0.3" strokeLinejoin="round" />
      <path d="m8.4 19 2.6-1.3-2.3-1.8-.3 3.1Z" fill="#E4761B" stroke="#E4761B" strokeWidth="0.3" strokeLinejoin="round" />
      <path d="m13 17.7 2.6 1.3-.3-3.1L13 17.7Z" fill="#E4761B" stroke="#E4761B" strokeWidth="0.3" strokeLinejoin="round" />
      <circle cx="12" cy="12" r="11" stroke="currentColor" strokeOpacity="0.15" fill="none" />
    </svg>
  );
}
