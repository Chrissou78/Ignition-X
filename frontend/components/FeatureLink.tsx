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
  const isCrossOrigin = href.startsWith("http");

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
