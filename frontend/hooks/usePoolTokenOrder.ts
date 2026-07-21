/// Uniswap V3 always orders a pool's token0/token1 by raw address comparison
/// (lower address = token0) — the exact same rule LaunchFactory.sol uses to
/// decide ordering at launch time. That means which side the project token
/// landed on is knowable for free from the two addresses alone; it never
/// actually needs an on-chain `token0()` read against the pool. Deriving it
/// this way means a token page still renders (chart included) even if its
/// Supabase row is missing `pool_address` or the pool hasn't been indexed
/// yet — only the *live* price/tick (which genuinely requires reading the
/// pool) degrades, not the whole page.
export function usePoolTokenOrder(tokenAddress: string, wethAddress: string) {
  const projectTokenIsToken0 = tokenAddress.toLowerCase() < wethAddress.toLowerCase();
  return { projectTokenIsToken0 };
}
