// The chain registry (config/chains/registry.json, generated into config/chains.generated.ts): every chain the site
// knows, live or coming soon. Live chains also have a full ChainUiConfig in config/chains.ts.
import { REGISTRY, type FeatureKey, type RegistryChain } from "../config/chains.generated";

export type { FeatureKey, RegistryChain };

/** Feature subdomains (lock.ignition-x.com). The ONE list: canonical URLs, middleware, link builders and the coming-soon
 *  button all read it. A chain slug can never equal one of these (validateRegistry). */
export const FEATURE_SUBDOMAINS = ["swap", "disperse", "create", "pool", "leaderboard", "stake", "rwa", "nft", "lock", "bet"] as const;

/** Public host names that differ from the feature's internal name. The swap feature (route /[chain]/swap, feature key
 *  "swap") is called Bridge and lives on bridge.ignition-x.com; swap.ignition-x.com 308-redirects there (middleware).
 *  Inside the app the subdomain is still "swap": the host is turned back into it once (canonicalSubdomain, in
 *  middleware and the root layout), and every URL built for a visitor goes through publicSubdomain. */
export const PUBLIC_SUBDOMAINS: Readonly<Partial<Record<(typeof FEATURE_SUBDOMAINS)[number], string>>> = { swap: "bridge" };

/** Host labels that are another name for a feature subdomain (bridge -> swap). */
export const SUBDOMAIN_ALIASES: Readonly<Record<string, (typeof FEATURE_SUBDOMAINS)[number]>> = Object.fromEntries(
  Object.entries(PUBLIC_SUBDOMAINS).map(([feature, host]) => [host, feature]),
) as Record<string, (typeof FEATURE_SUBDOMAINS)[number]>;

/** The host label a visitor reached -> the app's internal subdomain. */
export function canonicalSubdomain(label: string): string {
  return Object.hasOwn(SUBDOMAIN_ALIASES, label) ? SUBDOMAIN_ALIASES[label] : label;
}

/** A feature subdomain -> the host label its public URLs use. */
export function publicSubdomain(feature: string): string {
  return Object.hasOwn(PUBLIC_SUBDOMAINS, feature) ? PUBLIC_SUBDOMAINS[feature as keyof typeof PUBLIC_SUBDOMAINS]! : feature;
}

/** Top-level paths that are not chains. A chain slug or routeSlug equal to one would shadow the page. */
export const RESERVED_SEGMENTS = ["admin", "api", "docs", "kyc", "disclaimer", "_next"] as const;

/** Route segment under /[chain]/ -> the registry feature that page belongs to. The launcher lives at /create, token
 *  pages belong to the launchpad. */
export const SEGMENT_FEATURE = {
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
} as const satisfies Record<string, FeatureKey>;

export type FeatureSegment = keyof typeof SEGMENT_FEATURE;

export function featureForSegment(segment: string | undefined): FeatureKey | undefined {
  return segment !== undefined && Object.hasOwn(SEGMENT_FEATURE, segment) ? SEGMENT_FEATURE[segment as FeatureSegment] : undefined;
}

export function featureAvailable(entry: RegistryChain, feature: FeatureKey): boolean {
  return entry.status === "live" && entry.features.includes(feature);
}

export function registryBySegment(segment: string): RegistryChain | undefined {
  return REGISTRY.find((c) => c.routeSlug === segment || c.slug === segment);
}

export function liveChains(): RegistryChain[] {
  return REGISTRY.filter((c) => c.status === "live");
}

/** The public URL segment (the numeric chain id) for either identifier, live or coming soon. Unknown input is returned
 *  unchanged so a caller can never silently drop a path segment. */
export function routeSlugFor(slugOrRouteSlug: string): string {
  return registryBySegment(slugOrRouteSlug)?.routeSlug ?? slugOrRouteSlug;
}

/** True when this is the legacy name slug ("base") rather than the canonical numeric one ("8453"): the condition
 *  middleware 308-redirects on. Applies to coming-soon chains as well. */
export function isLegacyChainSlug(segment: string): boolean {
  const c = registryBySegment(segment);
  return Boolean(c && c.routeSlug !== segment);
}

/** The chain the site defaults to and links back to: the first live mainnet in the registry (Robinhood). */
export function defaultLiveChain(): RegistryChain {
  const c = liveChains().find((x) => !x.isTestnet);
  if (!c) throw new Error("chainRegistry: the registry has no live mainnet chain");
  return c;
}

/** The chains the picker offers: mainnets only, live ones first, then coming soon, each group in registry order. */
export function pickerChains(): RegistryChain[] {
  const main = REGISTRY.filter((c) => !c.isTestnet);
  return [...main.filter((c) => c.status === "live"), ...main.filter((c) => c.status !== "live")];
}

// Hosts and URL shapes that mean "this RPC URL carries a key". The registry is public and ships to the browser.
const KEYED_RPC = /alchemy|infura|quiknode|drpc|helius|blastapi|getblock|api[_-]?key=|\/v2\/[A-Za-z0-9]{16,}|ankr\.com\/[a-f0-9]{16,}/i;

export function validateRegistry(list: RegistryChain[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  for (const c of list) {
    for (const k of [`id:${c.chainId}`, `slug:${c.slug}`]) seen.set(k, (seen.get(k) ?? 0) + 1);
    if (c.routeSlug !== String(c.chainId)) problems.push(`${c.slug}: routeSlug must equal the chain id`);
    if (c.status === "coming-soon" && c.features.length > 0) problems.push(`${c.slug}: a coming-soon chain has no live feature`);
    if (c.status === "live" && c.features.length === 0) problems.push(`${c.slug}: a live chain needs at least one feature`);
    if (c.status === "live" && c.wrappedNative === null) problems.push(`${c.slug}: a live chain needs a wrappedNative address`);
    if (c.isTestnet && c.status === "coming-soon") problems.push(`${c.slug}: a testnet cannot be coming-soon`);
    for (const [what, v] of [["slug", c.slug], ["routeSlug", c.routeSlug]] as const) {
      if ((RESERVED_SEGMENTS as readonly string[]).includes(v)) problems.push(`${c.slug}: ${what} "${v}" is a reserved top-level path`);
      if ((FEATURE_SUBDOMAINS as readonly string[]).includes(v)) problems.push(`${c.slug}: ${what} "${v}" is a feature subdomain name`);
    }
    if (c.wrappedNative !== null && !/^0x[0-9a-fA-F]{40}$/.test(c.wrappedNative)) problems.push(`${c.slug}: wrappedNative is not an address`);
    if (!/^https:\/\//.test(c.rpcUrl) || !/^https:\/\//.test(c.explorerUrl)) problems.push(`${c.slug}: rpcUrl and explorerUrl must be https`);
    if (KEYED_RPC.test(c.rpcUrl)) problems.push(`${c.slug}: rpcUrl must be a public endpoint (no keyed provider)`);
  }
  for (const [k, n] of seen) if (n > 1) problems.push(`duplicate ${k}`);
  return problems;
}
