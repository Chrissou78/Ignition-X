// Brand structured data for search engines: who runs the site and where to find it on X.
export const X_URL = "https://x.com/IgnitionXLP";

export function siteJsonLd(): object[] {
  return [
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Ignition X",
      url: "https://ignition-x.com",
      logo: "https://ignition-x.com/brand/ignitionx-logo-512.png",
      sameAs: [X_URL],
    },
    { "@context": "https://schema.org", "@type": "WebSite", name: "Ignition X", url: "https://ignition-x.com" },
  ];
}
