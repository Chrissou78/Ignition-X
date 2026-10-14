import { permanentRedirect } from "next/navigation";
import { chains } from "@/config/chains";

// One hop to the canonical board URL (/4663). Redirecting to chains[0].slug went through /robinhood first.
export default function RootPage() {
  permanentRedirect(`/${chains[0].routeSlug}`);
}
