// Plain data shared across the core. No behaviour, no imports, no I/O.
//
// A position is denominated in USD NOTIONAL plus an ENTRY PRICE — never in
// asset quantity. Quantity would drag a third scale (18dp) through every
// formula for no benefit: the engine only ever needs position value and a
// price ratio, and the execution layer converts USD to quantity at the moment
// it actually trades. One fewer scale is one fewer class of bug.

export type Side = "long" | "short";

export interface Position {
  id: string;
  accountId: string;
  marketId: string;
  side: Side;
  /** USD 6dp. Isolated margin posted against this position alone. */
  collateral: bigint;
  /** USD 6dp, at entry. The principal the position was opened for. */
  notional: bigint;
  /** PRICE 8dp. */
  entryPrice: bigint;
  /** USD 6dp, signed. Positive means the trader owes funding. */
  fundingOwed: bigint;
  openedAt: Date;
}

export interface BookState {
  marketId: string;
  /** USD 6dp, sum of open long notional at current mark. */
  longOi: bigint;
  /** USD 6dp, sum of open short notional at current mark. */
  shortOi: bigint;
}
