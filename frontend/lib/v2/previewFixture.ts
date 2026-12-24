import type { TokenDetailRow } from "../api";
import type { V2SwapDbRow } from "./tokenPage";

// A synthetic V2 launch for the dev-only preview route (app/[chain]/dev/v2-preview) and the token-page tests.
// It is launch A of indexer/src/v2/fixtures/fork-scenario.json (an ETH pair, 1% creator tax to the creator, base
// fee to stakers, two whitelisted wallets, a 0.01 ETH first buy, a 10-minute stealth window), run through the
// indexer's own launchRow / whitelistRows / swapRow so the columns are exactly what the indexer writes. The
// addresses are the fork's, not mainnet's, so on-chain reads for this pool come back empty on mainnet; the
// preview checks layout, states and copy, not live data. `id` is negative so no database row can match it.

export const PREVIEW_LAUNCH_A: TokenDetailRow = {
  id: -1,
  position_id: null,
  token_address: "0x24668f1f78ee4500834e4AFFe2767F2376356b4F",
  pool_address: null,
  creator: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  name: "Fixture A",
  symbol: "FXA",
  nft_token_id: null,
  tx_hash: "0x5409adf14543ec3a858f0770b19f6d7040f8901bafaa0450e2a809225c6bc302",
  block_number: "83686986",
  timestamp: "2026-10-08T23:04:56.000Z",
  graduated: false,
  graduated_at: null,
  // The indexer's running pool value after the swaps below: the ETH paid in by the buys less the ETH paid out
  // by the sell (tokenPage.test.mts recomputes it from PREVIEW_SWAPS_A).
  eth_collected_running: 0.09255408632058869,
  fee_mode: "stakers",
  cto_at: null,
  cto_reason: null,
  version: 2,
  pool_id: "0xd001d1cf68ca2c7fa9a6218d1568494c34807969824d5997ba42bac96158f7de",
  pair_currency: "0x0000000000000000000000000000000000000000",
  pair_symbol: "ETH",
  pair_decimals: 18,
  token_is_currency0: false,
  tick_spacing: 200,
  range_tick_lower: 46000,
  range_tick_upper: 206800,
  oracle_mean_tick: 0,
  creator_tax_bps: 100,
  base_dest: 0,
  tax_dest: 1,
  stealth_until: "2026-10-08T23:14:56.000Z",
  staking_pool_address: "0xB559eb242BCf7287D65cC2383b5fa9Af6DaF210a",
  creator_vault_address: "0x9626530BdeaF8bC10F947C48Ac755Dac550fCC0e",
  first_buy_amount: "10000000000000000",
  first_buy_tokens_out: "9288285201090794492466890",
  fee_locker_positions: null,
  launch_metadata: null,
};

export const PREVIEW_WHITELIST_A = ["0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955"];

// Launch A's swaps in chain order: the creator's first buy (launch second), a whitelisted buy and a sniped buy
// (second 1), then an ordinary buy, a sell and two later buys.
export const PREVIEW_SWAPS_A: V2SwapDbRow[] = [
  { wallet: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount0: "-9800000000000000", amount1: "9288285201090794492466890", tx_hash: "0x5409adf14543ec3a858f0770b19f6d7040f8901bafaa0450e2a809225c6bc302", log_index: 10, block_number: "83686986", timestamp: "2026-10-08T23:04:56.000Z", is_fee_liquidation: false, fee_platform: "50000000000000", fee_base: "50000000000000", fee_tax: "100000000000000", snipe_tax_tokens: null, volume_eth: 0.01 },
  { wallet: "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", amount0: "-9800000000000000", amount1: "9117383226574174969782203", tx_hash: "0x0391987679e617c80951641cbc703109364467f1d9d65ee2e0cc8647c7442b57", log_index: 2, block_number: "83686987", timestamp: "2026-10-08T23:04:57.000Z", is_fee_liquidation: false, fee_platform: "50000000000000", fee_base: "50000000000000", fee_tax: "100000000000000", snipe_tax_tokens: null, volume_eth: 0.01 },
  { wallet: "0x976EA74026E726554dB657fA54763abd0C3a0aa9", amount0: "-9800000000000000", amount1: "8951155079703246306387669", tx_hash: "0x66e755281a08e6ca9c6a285554cacd3123c87c45fdb0cdbac1992661732924db", log_index: 2, block_number: "83686988", timestamp: "2026-10-08T23:04:57.000Z", is_fee_liquidation: false, fee_platform: "50000000000000", fee_base: "50000000000000", fee_tax: "100000000000000", snipe_tax_tokens: "5907762352604142562215861", volume_eth: 0.01 },
  { wallet: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", amount0: "-49000000000000000", amount1: "42414527368794377844933475", tx_hash: "0x6107531e8c795e63734ec0fe37174fc76168540178b326153d6e2ec905e6943b", log_index: 2, block_number: "83686990", timestamp: "2026-10-08T23:05:00.000Z", is_fee_liquidation: false, fee_platform: "250000000000000", fee_base: "250000000000000", fee_tax: "500000000000000", snipe_tax_tokens: null, volume_eth: 0.05 },
  { wallet: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", amount0: "25045913679411318", amount1: "-21207263684397188922466737", tx_hash: "0xcfd46adfd0a344baf5bce895f1bf0888182d8b903b62df9202a09f53f985c6be", log_index: 0, block_number: "83686993", timestamp: "2026-10-08T23:05:01.000Z", is_fee_liquidation: false, fee_platform: "125229568397056", fee_base: "125229568397056", fee_tax: "250459136794114", snipe_tax_tokens: null, volume_eth: 0.02504591367941132 },
  { wallet: "0x976EA74026E726554dB657fA54763abd0C3a0aa9", amount0: "-19600000000000000", amount1: "16676814153094867808208082", tx_hash: "0x387b7d5803c5e93ad04ff068739994f4e7fb3ecf3b7f346ebba3413b6d6d71d0", log_index: 2, block_number: "83687002", timestamp: "2026-10-08T23:05:14.000Z", is_fee_liquidation: false, fee_platform: "100000000000000", fee_base: "100000000000000", fee_tax: "200000000000000", snipe_tax_tokens: null, volume_eth: 0.02 },
  { wallet: "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", amount0: "-19600000000000000", amount1: "16102452315898952419653549", tx_hash: "0x36b4a8bd6039118da2b7d564bed93eb99192fe17b104a7f5fce1ec75b61dcf17", log_index: 2, block_number: "83687005", timestamp: "2026-10-08T23:05:15.000Z", is_fee_liquidation: false, fee_platform: "100000000000000", fee_base: "100000000000000", fee_tax: "200000000000000", snipe_tax_tokens: null, volume_eth: 0.02 },
];

/** The pool tick after the last of those swaps, for showing price and bonding progress without a live pool. */
export const PREVIEW_TICK_A = 205103;
