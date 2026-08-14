// lib/traitAssignment.ts
//
// Turns a creator's trait definitions ("Background: Red 65%, Blue 30%, Gold 5%")
// into one attribute set per token, the shape ERC-721 metadata expects.
//
// Assignment is weighted-random and SEEDED. A seed matters for two reasons:
// the same definitions always produce the same collection, so a creator who
// re-runs an upload after a failed transaction does not silently get a
// different set of NFTs; and it makes the distribution testable at all.

export interface TraitValue {
  value: string;
  /** Relative weight. Values need not sum to anything in particular — a
   *  value's chance is its weight over the trait's total. */
  weight: number;
}

export interface TraitDefinition {
  name: string;
  values: TraitValue[];
}

export interface TokenAttributes {
  attributes: { trait_type: string; value: string }[];
}

/** Deterministic PRNG (mulberry32). Not cryptographic — nobody is betting
 *  against this, it just needs a repeatable, well-spread sequence. */
function makeRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickWeighted(values: TraitValue[], rand: () => number): string {
  const total = values.reduce((sum, v) => sum + Math.max(0, v.weight), 0);
  // All weights zero (or negative) is a caller error, but falling back to a
  // uniform pick beats throwing halfway through generating a collection.
  if (total <= 0) return values[Math.floor(rand() * values.length)].value;

  let roll = rand() * total;
  for (const v of values) {
    roll -= Math.max(0, v.weight);
    if (roll <= 0) return v.value;
  }
  return values[values.length - 1].value;
}

/** How many distinct combinations the definitions can produce. Returns
 *  Infinity-safe numbers only — a creator with 10 traits of 10 values each
 *  has 10 billion, which is fine as a float for a "is this bigger than the
 *  supply" comparison. */
export function combinationCount(traits: TraitDefinition[]): number {
  if (traits.length === 0) return 0;
  return traits.reduce((product, t) => product * Math.max(1, t.values.length), 1);
}

/** Expected count of each value across `supply` tokens, for the UI's rarity
 *  preview. Expected, not actual — the real draw is random. */
export function expectedCounts(trait: TraitDefinition, supply: number): { value: string; pct: number; expected: number }[] {
  const total = trait.values.reduce((sum, v) => sum + Math.max(0, v.weight), 0);
  return trait.values.map((v) => {
    const pct = total > 0 ? (Math.max(0, v.weight) / total) * 100 : 100 / trait.values.length;
    return { value: v.value, pct, expected: Math.round((pct / 100) * supply) };
  });
}

/**
 * One attribute set per token.
 *
 * Duplicate combinations are avoided on a best-effort basis, and the trade-off
 * is worth stating plainly because it is not free.
 *
 * Weights and uniqueness pull against each other. Three backgrounds at 65/30/5
 * and two hats give six combinations, so a six-piece collection can only be
 * all-distinct if Gold appears in a third of it — when the creator asked for
 * 5%. The retry loop below pushes toward distinctness, which means that in a
 * TIGHT space (supply close to the combination count) the realised rarity
 * drifts away from the declared weights. In a roomy space the two goals do not
 * conflict and both hold.
 *
 * That is the right default — a duplicate NFT reads as a bug to a buyer, while
 * "5%" at a supply of six was never meaningful anyway — but it is only
 * acceptable if the creator is told. `combinationCount` exists so the UI can
 * warn before they commit, rather than letting them find out in the minted
 * collection.
 */
export function assignTraits(
  traits: TraitDefinition[],
  supply: number,
  seed = 1
): TokenAttributes[] {
  if (supply <= 0) return [];
  const usable = traits.filter((t) => t.name.trim().length > 0 && t.values.length > 0);
  if (usable.length === 0) return Array.from({ length: supply }, () => ({ attributes: [] }));

  const rand = makeRandom(seed);
  const seen = new Set<string>();
  const canBeUnique = combinationCount(usable) >= supply;
  // Bounded so a near-exhausted combination space cannot stall generation.
  // Higher than it looks like it needs to be: a rare value (5%) takes many
  // draws to surface, so a small retry budget leaves easy duplicates on the
  // table even when the space has plenty of room.
  const MAX_ATTEMPTS = 200;

  const out: TokenAttributes[] = [];
  for (let i = 0; i < supply; i++) {
    let attributes: { trait_type: string; value: string }[] = [];
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      attributes = usable.map((t) => ({ trait_type: t.name.trim(), value: pickWeighted(t.values, rand) }));
      const key = attributes.map((a) => `${a.trait_type}=${a.value}`).join("|");
      if (!canBeUnique || !seen.has(key)) {
        seen.add(key);
        break;
      }
    }
    out.push({ attributes });
  }
  return out;
}
