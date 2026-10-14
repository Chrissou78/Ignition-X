// The share image's logo fetch, cached 5 minutes per URL so crawlers and link previews do not each re-download the
// file from the gateway. A null result (refused, slow, unreadable) is cached too. Kept apart from lib/seo/ogLogo.ts so
// that file stays pure and testable without next/cache.
import { unstable_cache } from "next/cache";
import { fetchLogoDataUrl } from "./ogLogo";

export const getLogoDataUrl = unstable_cache((url: string) => fetchLogoDataUrl(url), ["seo-og-logo"], { revalidate: 300 });
