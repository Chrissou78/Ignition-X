// The chain registry (config/chains/registry.json, generated into config/chains.generated.ts): every chain the site
// knows, live or coming soon. Live chains also have a full ChainUiConfig in config/chains.ts.
import { REGISTRY, type RegistryChain } from "../config/chains.generated";

export type { RegistryChain };

export function registryBySegment(segment: string): RegistryChain | undefined {
  return REGISTRY.find((c) => c.routeSlug === segment || c.slug === segment);
}

export function liveChains(): RegistryChain[] {
  return REGISTRY.filter((c) => c.status === "live");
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
    if (c.wrappedNative !== null && !/^0x[0-9a-fA-F]{40}$/.test(c.wrappedNative)) problems.push(`${c.slug}: wrappedNative is not an address`);
    if (!/^https:\/\//.test(c.rpcUrl) || !/^https:\/\//.test(c.explorerUrl)) problems.push(`${c.slug}: rpcUrl and explorerUrl must be https`);
    if (KEYED_RPC.test(c.rpcUrl)) problems.push(`${c.slug}: rpcUrl must be a public endpoint (no keyed provider)`);
  }
  for (const [k, n] of seen) if (n > 1) problems.push(`duplicate ${k}`);
  return problems;
}
