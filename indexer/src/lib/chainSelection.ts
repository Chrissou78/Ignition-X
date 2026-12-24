// Which chains the indexer process works on. Pure, so the rules are testable without booting the indexer.
//
//   - INDEXER_CHAINS unset or blank: every configured chain (config/chains.ts holds live registry chains only).
//   - INDEXER_CHAINS set: the listed slugs, in config order. A slug that is in the registry but not live is
//     refused with a warning naming it (a coming-soon chain has no deployed contracts to index), and a slug the
//     registry does not know at all is warned about as before.
//   - Nothing left to index throws: a typo'd slug would otherwise look like a healthy but idle process.

export interface SelectableChain {
  slug: string;
}

export interface RegistryEntry {
  slug: string;
  status: string;
}

export interface ChainSelection<T extends SelectableChain> {
  selected: T[];
  /** Named in INDEXER_CHAINS, in the registry, but not live: ignored. */
  notLive: string[];
  /** Named in INDEXER_CHAINS, known neither as a configured chain nor in the registry: ignored. */
  unknown: string[];
}

export function selectChains<T extends SelectableChain>(
  raw: string | undefined,
  configured: readonly T[],
  registry: readonly RegistryEntry[],
): ChainSelection<T> {
  const trimmed = raw?.trim();
  if (!trimmed) return { selected: [...configured], notLive: [], unknown: [] };

  const wanted = new Set(trimmed.split(",").map((s) => s.trim()).filter(Boolean));
  const liveSlugs = new Set(registry.filter((r) => r.status === "live").map((r) => r.slug));
  const registrySlugs = new Set(registry.map((r) => r.slug));

  // A chain is indexed only if it is both configured and live in the registry.
  const selected = configured.filter((c) => wanted.has(c.slug) && liveSlugs.has(c.slug));
  const notLive = [...wanted].filter((w) => registrySlugs.has(w) && !liveSlugs.has(w));
  const unknown = [...wanted].filter((w) => !registrySlugs.has(w) && !configured.some((c) => c.slug === w));
  // A live registry chain that is named but has no config here is also unknown to the indexer.
  for (const w of wanted) {
    if (liveSlugs.has(w) && !configured.some((c) => c.slug === w)) unknown.push(w);
  }

  if (selected.length === 0) {
    throw new Error(
      `INDEXER_CHAINS="${trimmed}" matched no live configured chain — check the slugs in config/chains/registry.json and indexer/src/config/chains.ts`,
    );
  }
  return { selected, notLive, unknown };
}
