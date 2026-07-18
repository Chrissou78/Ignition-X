// components/FeatureLink.tsx
"use client";

import Link from "next/link";
import { ReactNode } from "react";

const SUBDOMAIN_FEATURES = ["swap", "disperse", "create", "stake", "leaderboard", "profile"];
const ROOT_DOMAIN = "hoodxchange.com";
const DEFAULT_CHAIN = "robinhood";

function buildHref(feature: string, chainSlug: string): { href: string; external: boolean } {
  if (typeof window === "undefined") {
    return { href: `/${chainSlug}/${feature}`, external: false };
  }

  const currentSubdomain = window.location.hostname.split(".")[0];
  const isOnRootDomain = !SUBDOMAIN_FEATURES.includes(currentSubdomain);

  // Same feature as current subdomain (or on root domain) -> relative,
  // stays client-side routed.
  if (currentSubdomain === feature || isOnRootDomain) {
    return { href: `/${chainSlug}/${feature}`, external: false };
  }

  const chainSegment = chainSlug === DEFAULT_CHAIN ? "" : `/${chainSlug}`;
  return {
    href: `${window.location.protocol}//${feature}.${ROOT_DOMAIN}${chainSegment}`,
    external: true,
  };
}

export function FeatureLink({
  feature,
  chainSlug,
  className,
  children,
}: {
  feature: string;
  chainSlug: string;
  className?: string;
  children: ReactNode;
}) {
  const { href, external } = buildHref(feature, chainSlug);

  if (external) {
    return (
      <a href={href} className={className}>
        {children}
      </a>
    );
  }

  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}
