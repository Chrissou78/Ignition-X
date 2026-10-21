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

/** The chains the picker offers: mainnets only, live ones first, then coming soon, each group in registry order. */
export function pickerChains(): RegistryChain[] {
  const main = REGISTRY.filter((c) => !c.isTestnet);
  return [...main.filter((c) => c.status === "live"), ...main.filter((c) => c.status !== "live")];
}

export function validateRegistry(list: RegistryChain[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  for (const c of list) {
    for (const k of [`id:${c.chainId}`, `slug:${c.slug}`]) seen.set(k, (seen.get(k) ?? 0) + 1);
    if (c.routeSlug !== String(c.chainId)) problems.push(`${c.slug}: routeSlug must equal the chain id`);
    if (c.status === "coming-soon" && c.features.length > 0) problems.push(`${c.slug}: a coming-soon chain has no live feature`);
    if (!/^https:\/\//.test(c.rpcUrl) || !/^https:\/\//.test(c.explorerUrl)) problems.push(`${c.slug}: rpcUrl and explorerUrl must be https`);
    if (/alchemy|infura|quiknode|drpc|helius|ankr\.com\/[a-f0-9]{16,}/i.test(c.rpcUrl)) problems.push(`${c.slug}: rpcUrl must be a public endpoint (no keyed provider)`);
  }
  for (const [k, n] of seen) if (n > 1) problems.push(`duplicate ${k}`);
  return problems;
}
