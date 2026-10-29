// When the swap page can trade an Ignition X V2 launch itself: one side is the launch token and the other is the
// currency its Uniswap V4 pool trades against (native ETH for an ETH pair, recorded as the zero address; USDG or
// cbBTC by address). That is one V4 swap through the Universal Router, the same one the token page sends. Any
// other pair would need a hop through another pool first, which the page does not build, so it offers to switch
// the other side to the pair currency instead.

const ZERO = "0x0000000000000000000000000000000000000000";

interface Side { address: string; isNative?: boolean }
interface Launch { token_address: string; pair_currency?: string | null }

function isPairCurrency(launch: Launch, t: Side): boolean {
  const pair = (launch.pair_currency ?? "").toLowerCase();
  if (!pair) return false;
  if (pair === ZERO) return !!t.isNative;
  return !t.isNative && t.address.toLowerCase() === pair;
}

/** "buy" when the launch is received for its pair currency, "sell" the other way round, null for any other pair. */
export function v4DirectSide(launch: Launch | null | undefined, tokenIn: Side | null | undefined, tokenOut: Side | null | undefined): "buy" | "sell" | null {
  if (!launch || !tokenIn || !tokenOut) return null;
  const token = launch.token_address.toLowerCase();
  const isToken = (t: Side) => !t.isNative && t.address.toLowerCase() === token;
  if (isToken(tokenOut) && isPairCurrency(launch, tokenIn)) return "buy";
  if (isToken(tokenIn) && isPairCurrency(launch, tokenOut)) return "sell";
  return null;
}

/** Whether a token-list entry is the launch's pair currency, to offer it as the other side. */
export function isLaunchPairCurrency(launch: Launch, t: Side): boolean {
  return isPairCurrency(launch, t);
}
