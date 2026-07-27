"use client";

import Link from "next/link";
import { ReactNode } from "react";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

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
  const subdomain = useSubdomain();
  const href = featureHref(feature, chainSlug, subdomain);
  // Whether this navigation crosses an origin isn't decidable from the href
  // string alone: on the root domain, featureHref deliberately returns a
  // same-looking relative path ("/robinhood/swap"), but middleware.ts
  // 308-redirects that to swap.hoodxchange.com regardless — the browser
  // follows a real top-level navigation through that redirect fine, but
  // Next's <Link> prefetch does an actual fetch() for the RSC payload,
  // which CORS then blocks on the destination. So the real condition is
  // just "are we already on that feature's own subdomain" — anything else
  // gets redirected server-side no matter how the href is spelled.
  const isCrossOrigin = subdomain !== feature;

  if (isCrossOrigin) {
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
