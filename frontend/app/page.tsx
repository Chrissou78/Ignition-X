import { permanentRedirect } from "next/navigation";
import { defaultLiveChain } from "@/lib/chainRegistry";

// One hop to the canonical board URL of the registry's default live chain (/4663), never through the name slug.
export default function RootPage() {
  permanentRedirect(`/${defaultLiveChain().routeSlug}`);
}
