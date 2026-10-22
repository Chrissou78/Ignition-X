// One answer to "what is this [chain] URL segment": a live chain (has a full ChainUiConfig), a chain that is on the
// registry but not live yet, or nothing we know. Layouts, metadata and the coming-soon page all read this.
import { getChainConfig, type ChainUiConfig } from "../config/chains";
import type { FeatureKey } from "../config/chains.generated";
import { defaultLiveChain, registryBySegment, type RegistryChain } from "./chainRegistry";

export { defaultLiveChain };

export type ResolvedChain =
  | { kind: "live"; entry: RegistryChain; config: ChainUiConfig }
  | { kind: "coming-soon"; entry: RegistryChain }
  | { kind: "unknown" };

let warned = false;

export function resolveChain(segment: string): ResolvedChain {
  const entry = registryBySegment(segment);
  if (!entry) return { kind: "unknown" };
  if (entry.status !== "live") return { kind: "coming-soon", entry };
  const config = getChainConfig(entry.slug);
  if (!config) {
    // A live registry entry without an operational config is a bug (config/chains.ts also throws at load for it).
    if (!warned) {
      warned = true;
      console.error(`resolveChain: "${entry.slug}" is live in the registry but has no config in config/chains.ts`);
    }
    return { kind: "unknown" };
  }
  return { kind: "live", entry, config };
}

export function featureAvailable(entry: RegistryChain, feature: FeatureKey): boolean {
  return entry.status === "live" && entry.features.includes(feature);
}

/** Route segment under /[chain]/ -> the registry feature that page belongs to. The launcher lives at /create. */
const SEGMENT_FEATURE: Record<string, FeatureKey> = {
  create: "launchpad",
  token: "launchpad",
  swap: "swap",
  lock: "lock",
  pool: "pool",
  disperse: "disperse",
  bet: "bet",
  nft: "nft",
  rwa: "rwa",
  stake: "stake",
  leaderboard: "leaderboard",
  calculator: "calculator",
};

export function featureForSegment(segment: string): FeatureKey | undefined {
  return SEGMENT_FEATURE[segment];
}

/** True when a page on this chain/feature may be shown and indexed: live, mainnet, and the feature is offered. */
export function isIndexable(r: ResolvedChain, feature?: FeatureKey): boolean {
  return r.kind === "live" && !r.config.isTestnet && (feature === undefined || featureAvailable(r.entry, feature));
}
