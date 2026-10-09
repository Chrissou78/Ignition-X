import { getAddress, isAddress, parseUnits, zeroAddress, type Address } from "viem";
import { feeBreakdown, slippageMinOut } from "./math";

// What the V2 create form turns into: the factory's `LaunchParams`, the value to send with the call, and the
// messages that stop a launch the factory would revert. Everything here is pure so it can be tested without a
// wallet or a chain; the form only feeds it state and live reads.

/** `Dest` in IIgnitionXHook.sol: where a launch's base-fee share or creator tax is paid out. */
export const DEST = { Stakers: 0, Creator: 1, Burn: 2 } as const;
export type Dest = (typeof DEST)[keyof typeof DEST];

// The factory's constants, copied so the form can validate without a round trip. createParams.test.mts asserts
// each equals the value in LaunchFactoryV2.sol, so a change to the contract cannot leave them silently stale.
export const CREATION_FEE = 500_000_000_000_000n; // 0.0005 ether
export const MAX_CREATOR_TAX_BPS = 300;
export const MAX_WHITELIST = 10;
export const MAX_STEALTH_MINUTES = 60;
export const LAUNCH_COOLDOWN_SECONDS = 3600;
/** The creator tax moves in 0.1% steps, the granularity of the slider. */
export const TAX_STEP_BPS = 10;
/// The first-buy slippage a form starts with. For an ERC-20 pair the range's lower tick is floored to the
/// 200-tick spacing, about 2% in price, so if the pair's 30-minute mean tick crosses a spacing boundary between
/// the preview and the launch block the real output can differ by about that much; 3% leaves room for it. ETH's
/// range is a constant and has no such step.
export const DEFAULT_SLIPPAGE_BPS_NATIVE = 100;
export const DEFAULT_SLIPPAGE_BPS_ERC20 = 300;
export const defaultSlippageBps = (native: boolean) => (native ? DEFAULT_SLIPPAGE_BPS_NATIVE : DEFAULT_SLIPPAGE_BPS_ERC20);
/** Bounds of the first-buy slippage the form lets a creator pick, in basis points. */
export const MIN_SLIPPAGE_BPS = 10;
export const MAX_SLIPPAGE_BPS = 5000;

export interface TokenInfo {
  deployer: Address;
  logo: string;
  description: string;
  socials: { telegram: string; twitter: string; discord: string; website: string; farcaster: string };
}

export interface LaunchParams {
  name: string;
  symbol: string;
  pair: Address;
  baseDest: Dest;
  creatorTaxBps: number;
  taxDest: Dest;
  stealthMinutes: number;
  whitelist: Address[];
  firstBuyAmount: bigint;
  minTokensOut: bigint;
  info: TokenInfo;
}

export interface V2FormState {
  name: string;
  symbol: string;
  /** The pair currency's address; the zero address is native ETH. */
  pair: Address;
  pairDecimals: number;
  baseDest: Dest;
  taxDest: Dest;
  taxBps: number;
  stealthMinutes: number;
  /** The whitelist editor's raw text: addresses separated by new lines, commas or spaces. */
  whitelist: string;
  /** The first buy as typed, in whole units of the pair token (empty for none). */
  firstBuy: string;
  slippageBps: number;
  /**
   * What the first buy is expected to return (`previewFirstBuyTokens`), in the launched token's raw units. The
   * minimum output signed is this less the slippage; it is ignored when there is no first buy.
   */
  expectedTokensOut: bigint;
}

export const isNativePair = (pair: string) => pair.toLowerCase() === zeroAddress;

/** Whole units of a tax percentage as the contract's basis points, snapped to the slider's 0.1% steps. */
export function taxPercentToBps(percent: number): number {
  if (!Number.isFinite(percent)) return 0;
  const bps = Math.round((percent * 100) / TAX_STEP_BPS) * TAX_STEP_BPS;
  return Math.min(MAX_CREATOR_TAX_BPS, Math.max(0, bps));
}

export interface ParsedWhitelist {
  /** Checksummed, in the order typed, one entry per wallet however it was cased. */
  addresses: Address[];
  /** Entries that are not an address, are the zero address, or are mixed case with a bad checksum. */
  invalid: string[];
  /** Entries that repeated an earlier one (compared case-insensitively). */
  duplicates: string[];
}

/// Splits the editor text into wallets. A mixed-case entry must carry a valid checksum (viem's strict check),
/// which catches a mistyped character; an all-lower or all-upper entry has no checksum to check and is taken
/// as typed. The factory itself rejects the zero address, contracts and allowlisted routers; only the first is
/// knowable here.
export function parseWhitelist(text: string): ParsedWhitelist {
  const seen = new Set<string>();
  const out: ParsedWhitelist = { addresses: [], invalid: [], duplicates: [] };
  for (const raw of text.split(/[\s,;]+/)) {
    const entry = raw.trim();
    if (!entry) continue;
    // viem's strict check treats an all-upper-case hex body as a (wrong) checksum, but like all-lower-case it
    // carries none, so it is taken as typed and only genuinely mixed case is checked.
    const body = /^0x[0-9a-fA-F]{40}$/.test(entry) ? entry.slice(2) : null;
    const noChecksum = body !== null && (body === body.toLowerCase() || body === body.toUpperCase());
    const key = entry.toLowerCase();
    if (key === zeroAddress || !(noChecksum || isAddress(entry))) {
      out.invalid.push(entry);
      continue;
    }
    if (seen.has(key)) {
      out.duplicates.push(entry);
      continue;
    }
    seen.add(key);
    out.addresses.push(getAddress(key));
  }
  return out;
}

/** The first buy in the pair token's raw units, 0n for none, or null when the text is not a valid amount. */
export function parseFirstBuy(text: string, pairDecimals: number): bigint | null {
  const t = text.trim();
  if (!t) return 0n;
  if (!/^\d*\.?\d*$/.test(t) || t === ".") return null;
  const [, frac = ""] = t.split(".");
  if (frac.length > pairDecimals) return null;
  try {
    return parseUnits(t, pairDecimals);
  } catch {
    return null;
  }
}

/// The destination the contract is told for the creator tax. With no tax the tax bucket only ever holds a wei
/// of rounding dust, so it follows the base destination instead of the (hidden) tax choice: a hidden
/// "Creator" would otherwise deploy a fee vault the launch never uses.
export function effectiveTaxDest(form: Pick<V2FormState, "taxBps" | "taxDest" | "baseDest">): Dest {
  return form.taxBps === 0 ? form.baseDest : form.taxDest;
}

export function buildLaunchParams(form: V2FormState, info: TokenInfo): LaunchParams {
  const firstBuyAmount = parseFirstBuy(form.firstBuy, form.pairDecimals) ?? 0n;
  const minTokensOut = firstBuyAmount > 0n ? slippageMinOut(form.expectedTokensOut, form.slippageBps) : 0n;
  // A first buy with no minimum would accept any output, so it is never built; validateV2Form reports this first.
  if (firstBuyAmount > 0n && minTokensOut <= 0n) throw new Error(MESSAGES.noPreview);
  return {
    name: form.name.trim(),
    symbol: form.symbol.trim(),
    pair: form.pair,
    baseDest: form.baseDest,
    creatorTaxBps: form.taxBps,
    taxDest: effectiveTaxDest(form),
    stealthMinutes: form.stealthMinutes,
    whitelist: parseWhitelist(form.whitelist).addresses,
    firstBuyAmount,
    // The factory reverts MinOutWithoutFirstBuy for a minimum with nothing to buy, so it is zero then.
    minTokensOut,
    info,
  };
}

/// The ETH to send with `createToken`: the creation fee, plus the first buy when the pair is native ETH. An
/// ERC-20 pair's first buy is not sent as value; the factory pulls it with transferFrom after an approval, so
/// the call carries only the fee. The factory requires this exactly (WrongValue otherwise). `creationFee`
/// defaults to the contract's constant; the form passes the live `creationFee()` read.
export function msgValueFor(form: Pick<V2FormState, "pair" | "firstBuy" | "pairDecimals">, creationFee: bigint = CREATION_FEE): bigint {
  const firstBuy = parseFirstBuy(form.firstBuy, form.pairDecimals) ?? 0n;
  return creationFee + (isNativePair(form.pair) ? firstBuy : 0n);
}

export interface ValidationCtx {
  isTickerTaken: boolean;
  /** Unix seconds at which this wallet's launch cooldown ends, or null when it is free to launch. */
  cooldownEndsAt: number | null;
  /** Unix seconds now. */
  now: number;
  /** Wallet addresses that are Ignition X contracts (factory, hook, escrow, PoolManager, routers); never whitelistable. */
  protocolAddresses?: readonly string[];
  /** Whitelist entries found to have contract code on chain (see isWalletCode). */
  contractWhitelistEntries?: readonly string[];
  /** True when the first buy is larger than the whole curve can fill (the factory would revert it). */
  firstBuyExceedsCurve?: boolean;
}

export const MESSAGES = {
  tickerTaken: "That ticker is already taken on Ignition X or on an earlier launch. Choose another.",
  cooldown: (seconds: number) => `Launch cooldown: you can launch again in ${Math.floor(seconds / 60)}m ${seconds % 60}s.`,
  name: "Enter a token name.",
  ticker: "The ticker must be 1 to 12 letters or digits, with no $, spaces or symbols.",
  pair: "Choose a pair.",
  tax: `The creator tax must be between 0% and ${MAX_CREATOR_TAX_BPS / 100}% in steps of 0.1%.`,
  stealth: `Stealth must be a whole number of minutes between 0 and ${MAX_STEALTH_MINUTES}.`,
  whitelistTooLong: `The whitelist can hold at most ${MAX_WHITELIST} wallets.`,
  whitelistInvalid: (entries: string[]) => `Not a valid wallet address: ${entries.join(", ")}.`,
  whitelistDuplicate: (entries: string[]) => `Listed more than once: ${entries.join(", ")}.`,
  firstBuy: "The first buy is not a valid amount for this pair.",
  slippage: `Slippage must be between ${MIN_SLIPPAGE_BPS / 100}% and ${MAX_SLIPPAGE_BPS / 100}%.`,
  whitelistProtocol: (entries: string[]) => `These are Ignition X contracts, not wallets, and cannot be whitelisted: ${entries.join(", ")}.`,
  whitelistContract: (entries: string[]) => `Whitelisted addresses must be wallets, not contracts: ${entries.join(", ")}.`,
  noPreview: "The first buy has no estimate yet, or is too small to buy any tokens. Enter a larger amount.",
  exceedsCurve: "The first buy is larger than the whole curve can fill. Lower it.",
} as const;

/// Whether an address may be whitelisted as far as its code goes, the factory's own test (LaunchFactoryV2.
/// _isWallet): no code, or an EIP-7702 delegated EOA, whose code is exactly the 23-byte designator 0xef0100
/// followed by the delegate's address. Any other code is a contract, which the factory refuses because it would
/// exempt everyone trading through it.
export function isWalletCode(code: string | undefined | null): boolean {
  if (!code || code === "0x") return true;
  return /^0xef0100[0-9a-f]{40}$/.test(code.toLowerCase());
}

/** The ticker the factory accepts: 1 to 12 ASCII letters or digits (LaunchFactoryV2._tickerHash). */
export const isValidTicker = (symbol: string) => /^[A-Za-z0-9]{1,12}$/.test(symbol.trim());

/// Every reason the launch cannot go ahead, as messages for the form. An empty list means it can. The wallet
/// balance and the pair allowance are checked by the form, which knows them.
export function validateV2Form(form: V2FormState, ctx: ValidationCtx): string[] {
  const errors: string[] = [];
  if (!form.name.trim()) errors.push(MESSAGES.name);
  if (!isValidTicker(form.symbol)) errors.push(MESSAGES.ticker);
  else if (ctx.isTickerTaken) errors.push(MESSAGES.tickerTaken);
  if (!form.pair || !isAddress(form.pair)) errors.push(MESSAGES.pair);

  if (!Number.isInteger(form.taxBps) || form.taxBps < 0 || form.taxBps > MAX_CREATOR_TAX_BPS || form.taxBps % TAX_STEP_BPS !== 0) {
    errors.push(MESSAGES.tax);
  }
  if (!Number.isInteger(form.stealthMinutes) || form.stealthMinutes < 0 || form.stealthMinutes > MAX_STEALTH_MINUTES) {
    errors.push(MESSAGES.stealth);
  }

  const wl = parseWhitelist(form.whitelist);
  if (wl.invalid.length > 0) errors.push(MESSAGES.whitelistInvalid(wl.invalid));
  if (wl.duplicates.length > 0) errors.push(MESSAGES.whitelistDuplicate(wl.duplicates));
  if (wl.addresses.length > MAX_WHITELIST) errors.push(MESSAGES.whitelistTooLong);
  const reserved = new Set((ctx.protocolAddresses ?? []).map((a) => a.toLowerCase()));
  const protocol = wl.addresses.filter((a) => reserved.has(a.toLowerCase()));
  if (protocol.length > 0) errors.push(MESSAGES.whitelistProtocol(protocol));
  const contractEntries = new Set((ctx.contractWhitelistEntries ?? []).map((a) => a.toLowerCase()));
  const contracts = wl.addresses.filter((a) => contractEntries.has(a.toLowerCase()) && !reserved.has(a.toLowerCase()));
  if (contracts.length > 0) errors.push(MESSAGES.whitelistContract(contracts));

  const firstBuy = parseFirstBuy(form.firstBuy, form.pairDecimals);
  if (firstBuy === null) errors.push(MESSAGES.firstBuy);
  else if (firstBuy > 0n) {
    if (form.slippageBps < MIN_SLIPPAGE_BPS || form.slippageBps > MAX_SLIPPAGE_BPS || !Number.isFinite(form.slippageBps)) {
      errors.push(MESSAGES.slippage);
    }
    if (form.expectedTokensOut <= 0n || slippageMinOut(form.expectedTokensOut, form.slippageBps) <= 0n) errors.push(MESSAGES.noPreview);
    if (ctx.firstBuyExceedsCurve) errors.push(MESSAGES.exceedsCurve);
  }

  if (ctx.cooldownEndsAt !== null && ctx.cooldownEndsAt > ctx.now) {
    errors.push(MESSAGES.cooldown(ctx.cooldownEndsAt - ctx.now));
  }
  return errors;
}

export interface FirstBuyPreview {
  /** The launched token received, in raw units (18 decimals). */
  tokensOut: bigint;
  /** The pair fee the first buy pays (1% plus the creator tax), in the pair's raw units. */
  fee: bigint;
  /** False when the amount runs past the far edge of the range, which the factory refuses. */
  fillsCurve: boolean;
}

/// What a first buy returns, computed from the launch's own range rather than read from a quote, because the
/// pool does not exist until the same transaction that buys from it. `factory.previewRange` returns the range
/// for the launched token as currency1 (a token that sorts first gets the mirror, which prices the same), and
/// the position there holds the whole supply as single-sided liquidity from the upper tick down to the lower.
/// Buying pair raw units `net` (the first buy less the hook's fee, which it takes from the input) moves 1/sqrtP
/// linearly: 1/sqrtP_new = 1/sqrtP_upper + net / L with L = supply / (sqrtP_upper - sqrtP_lower), and the token
/// out is L * (sqrtP_upper - sqrtP_new). This is the same curve as lib/launchConstants.previewTokensOut, but on
/// the range's own ticks and in raw units, so it holds for a pair with other decimals and a shifted range. It
/// is floating point, accurate to far better than any slippage tolerance the form allows.
export function previewFirstBuyTokens(
  range: { tickLower: number; tickUpper: number },
  pairIn: bigint,
  creatorTaxBps: number,
  supply: bigint = 1_000_000_000n * 10n ** 18n,
): FirstBuyPreview {
  if (pairIn <= 0n) return { tokensOut: 0n, fee: 0n, fillsCurve: true };
  const { net } = feeBreakdown(pairIn, creatorTaxBps);
  const fee = pairIn - net;
  const sqrt = (tick: number) => Math.pow(1.0001, tick / 2);
  const sqrtLower = sqrt(range.tickLower);
  const sqrtUpper = sqrt(range.tickUpper);
  const L = Number(supply) / (sqrtUpper - sqrtLower);
  const invNew = 1 / sqrtUpper + Number(net) / L;
  const unclamped = 1 / invNew;
  const fillsCurve = unclamped >= sqrtLower;
  const sqrtNew = Math.max(unclamped, sqrtLower);
  const out = L * (sqrtUpper - sqrtNew);
  // Capped at the supply because floating point can land a hair above it when the whole range is bought.
  const raw = Number.isFinite(out) && out > 0 ? BigInt(Math.floor(out)) : 0n;
  const tokensOut = raw > supply ? supply : raw;
  return { tokensOut, fee, fillsCurve };
}
