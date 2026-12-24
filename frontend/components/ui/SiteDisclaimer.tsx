// Site-wide affiliation disclaimer.
//
// Rendered from PageChrome, so it appears on every page rather than only the
// apex — the URL that drew a phishing report was a chain-scoped route
// (/robinhood, i.e. app/[chain]/page.tsx), not the home page, so a footer on
// the landing page alone would have missed it.
//
// Kept as plain server-rendered text with no client component and no JS gate:
// automated brand-protection scanners read the HTML they are served, and a
// disclaimer that only appears after hydration is a disclaimer they never see.
//
// The last line is the substantive answer to a phishing allegation. It is
// verifiably true of this codebase — there is no <form> element and no
// type="password" input anywhere in the app — and it states so where both a
// user and a scanner will encounter it.

import { X_URL } from "@/lib/seo/jsonLd";

export function SiteDisclaimer() {
  return (
    <footer className="border-t border-line mt-12 px-4 py-6 text-[11px] leading-relaxed text-muted">
      <div className="max-w-3xl mx-auto space-y-2">
        <p>
          <span className="font-bold text-cream">Ignition X is an independent project.</span>{" "}
          It is not affiliated with, endorsed by, sponsored by, or operated by Robinhood
          Markets, Inc. or any of its subsidiaries. &ldquo;Robinhood&rdquo; and
          &ldquo;Robinhood Chain&rdquo; identify the blockchain network this application
          connects to; those names and any related trademarks are the property of their
          respective owners and are used here only to identify that network.
        </p>
        <p>
          Ignition X has no user accounts and no login. It never asks for passwords,
          account credentials, government identification, card or bank details, or
          recovery phrases. All activity happens through your own self-custodial wallet,
          which you control.
        </p>
        <p>
          <a href="https://ignition-x.com/disclaimer" className="text-gold-lite hover:text-gold underline">
            Full disclaimer and trademark notice
          </a>
        </p>
        <p>
          <a href={X_URL} target="_blank" rel="me noopener noreferrer" className="text-cream hover:text-gold-lite font-bold">
            Follow Ignition X on X (@IgnitionXLP)
          </a>
        </p>
      </div>
    </footer>
  );
}
