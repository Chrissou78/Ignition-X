// components/icons/PlatformIcons.tsx
// Brand marks for the fixed extra-social platforms in lib/socialPlatforms.ts.
//
// Every one of these rendered as a generic Link2 before, so a token's TikTok,
// Instagram and Reddit links were three identical chain-link glyphs — the
// icons were decoration rather than information.
//
// Monochrome by construction: single-colour paths on `fill="currentColor"`, so
// they inherit the muted/accent hover states the surrounding link already sets
// and need no per-brand colour. Same shape and props as BrandIcons.tsx, which
// these sit alongside.
//
// Hand-embedded rather than pulling in react-icons or simple-icons: ten glyphs
// against a dependency whose full set is thousands, and the existing brand
// icons in this project are already inline for the same reason.
import { FileText, Link2 } from "lucide-react";
import type { SocialPlatformId } from "@/lib/socialPlatforms";

interface IconProps {
  size?: number;
  className?: string;
}

function Svg({ size = 14, className, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      {children}
    </svg>
  );
}

export function TikTokIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M12.53.02C13.84 0 15.14.01 16.44 0c.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z" />
    </Svg>
  );
}

// Built from primitives rather than one long path: the rounded square, the
// lens and the flash dot are exactly what the mark is, and a shape I can
// reason about beats a 40-node path I cannot check by eye.
export function InstagramIcon({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="2" y="2" width="20" height="20" rx="5" />
      <circle cx="12" cy="12" r="4.2" />
      <circle cx="17.6" cy="6.4" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function RedditIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M24 11.78a3.06 3.06 0 0 0-5.18-2.2 15.1 15.1 0 0 0-7.9-2.52l1.34-4.23 3.6.85a2.19 2.19 0 1 0 .25-1.47L11.9.2a.74.74 0 0 0-.88.5L9.4 5.82a15.1 15.1 0 0 0-8.22 2.53A3.06 3.06 0 1 0 .93 13.3a5.9 5.9 0 0 0-.07.93c0 4.47 5.28 8.1 11.79 8.1s11.79-3.63 11.79-8.1a5.9 5.9 0 0 0-.07-.92A3.06 3.06 0 0 0 24 11.78zM6.15 13.23a2.19 2.19 0 1 1 2.19 2.19 2.19 2.19 0 0 1-2.19-2.19zm9.9 5.2a6.53 6.53 0 0 1-4.06 1.24 6.53 6.53 0 0 1-4.06-1.25.6.6 0 1 1 .8-.88 5.4 5.4 0 0 0 3.26.93 5.4 5.4 0 0 0 3.26-.93.6.6 0 0 1 .8.89zm-.4-3a2.19 2.19 0 1 1 2.2-2.19 2.19 2.19 0 0 1-2.2 2.19z" />
    </Svg>
  );
}

export function YouTubeIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.54 12 3.54 12 3.54s-7.5 0-9.38.51A3.02 3.02 0 0 0 .5 6.19C0 8.07 0 12 0 12s0 3.93.5 5.81a3.02 3.02 0 0 0 2.12 2.14c1.88.51 9.38.51 9.38.51s7.5 0 9.38-.51a3.02 3.02 0 0 0 2.12-2.14C24 15.93 24 12 24 12s0-3.93-.5-5.81zM9.55 15.57V8.43L15.82 12z" />
    </Svg>
  );
}

export function GitHubIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.26.8-.58v-2.04c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.08-.75.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5 1 .1-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.1-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.64 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.8 5.63-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.21.69.82.57A12 12 0 0 0 12 .3z" />
    </Svg>
  );
}

export function MediumIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M13.54 12a6.8 6.8 0 0 1-6.77 6.82A6.8 6.8 0 0 1 0 12a6.8 6.8 0 0 1 6.77-6.82A6.8 6.8 0 0 1 13.54 12zM20.96 12c0 3.54-1.51 6.41-3.38 6.41-1.87 0-3.39-2.87-3.39-6.41s1.52-6.41 3.39-6.41S20.96 8.46 20.96 12zM24 12c0 3.17-.53 5.75-1.19 5.75-.66 0-1.19-2.58-1.19-5.75s.53-5.75 1.19-5.75C23.47 6.25 24 8.83 24 12z" />
    </Svg>
  );
}

export function TwitchIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M2.15 0 .5 4.24v17.4h5.9V24h3.3l2.35-2.36h4.8L23.5 15V0zm19.14 13.95-3.77 3.77h-5.9l-2.35 2.36v-2.36H4.28V1.9h17.01zM17.5 5.9v6.6h-2.36V5.9zm-5.9 0v6.6H9.25V5.9z" />
    </Svg>
  );
}

export function LinkedInIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05a3.74 3.74 0 0 1 3.37-1.85c3.6 0 4.27 2.37 4.27 5.46zM5.34 7.43a2.07 2.07 0 1 1 0-4.13 2.07 2.07 0 0 1 0 4.13zm1.78 13.02H3.55V9h3.57zM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.22.79 24 1.77 24h20.45c.98 0 1.78-.78 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z" />
    </Svg>
  );
}

export function FacebookIcon(p: IconProps) {
  return (
    <Svg {...p}>
      <path d="M24 12.07A12 12 0 1 0 10.13 24v-8.44H7.08v-3.49h3.05V9.42c0-3.01 1.79-4.67 4.53-4.67 1.31 0 2.69.24 2.69.24v2.96h-1.52c-1.49 0-1.96.93-1.96 1.88v2.24h3.33l-.53 3.49h-2.8V24A12 12 0 0 0 24 12.07z" />
    </Svg>
  );
}

/** Not a brand — a whitepaper is a document, so it gets a document glyph. */
export function WhitepaperIcon({ size = 14, className }: IconProps) {
  return <FileText size={size} className={className} />;
}

const BY_PLATFORM: Record<string, (p: IconProps) => React.ReactElement> = {
  tiktok: TikTokIcon,
  instagram: InstagramIcon,
  reddit: RedditIcon,
  youtube: YouTubeIcon,
  github: GitHubIcon,
  medium: MediumIcon,
  twitch: TwitchIcon,
  linkedin: LinkedInIcon,
  facebook: FacebookIcon,
  whitepaper: WhitepaperIcon,
};

/** Falls back to the generic link glyph for anything unmapped, so a platform
 *  added to SOCIAL_PLATFORMS without an icon here degrades rather than
 *  crashing — which is how this file's absence behaved for all ten. */
export function PlatformIcon({
  platform,
  size = 14,
  className,
}: {
  platform: SocialPlatformId | string;
  size?: number;
  className?: string;
}) {
  const Icon = BY_PLATFORM[platform];
  if (!Icon) return <Link2 size={size} className={className} />;
  return <Icon size={size} className={className} />;
}
