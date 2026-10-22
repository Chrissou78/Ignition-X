// frontend/app/[chain]/pool/page.tsx — formerly the "stake" route; this is
// the Uniswap V3 liquidity-provision page (add/remove LP, not token
// staking). The actual token-staking wallet page moved to "stake"
// (frontend/app/[chain]/stake/page.tsx, formerly "profile").
"use client";

import { useState, useMemo, useEffect } from "react";
import { useParams } from "next/navigation";
import { Shield, Droplet, BarChart3, Target, Lock } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAccount, useReadContract, useReadContracts, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { parseUnits, zeroAddress } from "viem";
import { getChainConfig } from "@/config/chains";
import { erc20Abi, factoryAbi, poolAbi, positionManagerAbi, liquidityFeeRouterAbi } from "@/config/abis";
import { useTokenList, TokenListEntry } from "@/hooks/useTokenList";
import {
  nearestUsableTick, fullRangeTicks, priceToTick, tickToPrice, priceToSqrtPriceX96, ratioToHumanPrice,
  amountsForLiquidityGivenOneSide,
} from "@/lib/uniswapV4"; // pure tick math — protocol-agnostic despite the filename
import { formatTokenAmount, formatInputAmount, formatNumber } from "@/lib/format";
import { maybeClaimLpFees } from "@/lib/feeClaim";
import { useLpPositions } from "@/hooks/useLpPositions";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { TokenSelector } from "@/components/swap/TokenSelector";
import { LpPositionCard } from "@/components/pool/LpPositionCard";
import { SlippageSettings, useSlippage } from "@/components/swap/SlippageSettings";

// These are the exact fee/tickSpacing pairs LaunchFactory and the swap page
// already scan — 1% is what every launch pool is created at, the other two
// are here so manually-created pools at those tiers are found too.
const FEE_TIERS = [
  { fee: 500, tickSpacing: 10, label: "0.05%" },
  { fee: 3000, tickSpacing: 60, label: "0.3%" },
  { fee: 10000, tickSpacing: 200, label: "1%" },
] as const;

const TRUST_FEATURES: { icon: LucideIcon; label: string; sub: string }[] = [
  { icon: Shield, label: "Secure", sub: "Non-custodial by design" },
  { icon: Droplet, label: "Flexible", sub: "Choose your fee tier" },
  { icon: BarChart3, label: "Efficient", sub: "Concentrated liquidity power" },
  { icon: Target, label: "Powered by", sub: "Uniswap V3" },
];

const ZOOM_LEVELS = [2, 5, 10, 25, 50] as const;

type RangeMode = "full" | "custom" | "single";
type SingleSide = "token" | "eth";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Position (0-1000) <-> price on a log-scale slider window [domainMin, domainMax].
const priceFromPos = (pos: number, domainMin: number, domainMax: number) =>
  domainMin * Math.pow(domainMax / domainMin, pos / 1000);
const posFromPrice = (price: number, domainMin: number, domainMax: number) => {
  if (!Number.isFinite(price) || price <= 0 || domainMin <= 0) return 0;
  return clamp(Math.round((1000 * Math.log(price / domainMin)) / Math.log(domainMax / domainMin)), 0, 1000);
};

// Trims a computed price down to a usable, parseable string for the text
// inputs — no comma grouping (would break parseFloat), enough precision
// for sub-1 prices to still show meaningful digits.
const formatPriceInput = (p: number): string => {
  if (!Number.isFinite(p) || p <= 0) return "";
  const digits = p >= 1 ? 6 : clamp(Math.ceil(-Math.log10(p)) + 6, 6, 12);
  return p.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
};

export default function PoolPage() {
  const { chain } = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(chain);
  const { address } = useAccount();
  const { slippage, setSlippage } = useSlippage();
  const { tokens: tokenList } = useTokenList(chainConfig);

  const [projectToken, setProjectToken] = useState<TokenListEntry | null>(null);
  const [feeIndex, setFeeIndex] = useState(2); // default 1% — matches LaunchFactory's fixed tier
  const [rangeMode, setRangeMode] = useState<RangeMode>("full");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [singleSide, setSingleSide] = useState<SingleSide>("token");
  const [singlePrice, setSinglePrice] = useState("");
  const [zoom, setZoom] = useState<number>(10);
  const [startPrice, setStartPrice] = useState("");
  const [amountToken, setAmountToken] = useState("");
  const [amountEth, setAmountEth] = useState("");

  // Pushing a range slider all the way to either edge means "no bound on
  // this side" — the actual full min/max tick the protocol supports, not
  // just whatever finite price the current zoom level happens to reach.
  const [minAtInfinity, setMinAtInfinity] = useState(false);
  const [maxAtInfinity, setMaxAtInfinity] = useState(false);
  const [singleAtInfinity, setSingleAtInfinity] = useState(false);

  // Guard: the counterpart side is always WETH, so native ETH or WETH itself
  // can't be picked as the "project token" — that would be a degenerate pair.
  const validProjectToken =
    projectToken && !projectToken.isNative && chainConfig &&
    projectToken.address.toLowerCase() !== chainConfig.wethAddress.toLowerCase()
      ? projectToken
      : null;

  const token0Addr = validProjectToken && chainConfig
    ? (BigInt(validProjectToken.address) < BigInt(chainConfig.wethAddress) ? validProjectToken.address : chainConfig.wethAddress)
    : undefined;
  const token1Addr = validProjectToken && chainConfig
    ? (BigInt(validProjectToken.address) < BigInt(chainConfig.wethAddress) ? chainConfig.wethAddress : validProjectToken.address)
    : undefined;
  const wethIsToken0 = !!token0Addr && !!chainConfig && token0Addr.toLowerCase() === chainConfig.wethAddress.toLowerCase();
  const decimals0 = wethIsToken0 ? 18 : (validProjectToken?.decimals ?? 18);
  const decimals1 = wethIsToken0 ? (validProjectToken?.decimals ?? 18) : 18;

  // --- Pool discovery: same factory + tier scan the swap page already uses
  // successfully, applied here across all 3 tiers so every tab shows status. ---
  const { data: poolResults } = useReadContracts({
    contracts: chainConfig && token0Addr && token1Addr
      ? FEE_TIERS.map((f) => ({
          address: chainConfig.uniswapFactoryAddress,
          abi: factoryAbi,
          functionName: "getPool" as const,
          args: [token0Addr, token1Addr, f.fee] as const,
          chainId: chainConfig.chainId,
        }))
      : [],
    query: { enabled: !!chainConfig && !!token0Addr && !!token1Addr },
  });

  const poolAddresses = useMemo(() => {
    if (!poolResults) return FEE_TIERS.map(() => undefined as `0x${string}` | undefined);
    return FEE_TIERS.map((_, i) => {
      const r = poolResults[i];
      return r?.status === "success" && r.result !== zeroAddress ? (r.result as `0x${string}`) : undefined;
    });
  }, [poolResults]);

  const existingPoolContracts = poolAddresses
    .map((addr) => (addr ? { address: addr, abi: poolAbi, functionName: "liquidity" as const, chainId: chainConfig?.chainId } : null))
    .filter((c): c is { address: `0x${string}`; abi: typeof poolAbi; functionName: "liquidity"; chainId: number | undefined } => c !== null);

  const { data: liquidityResults } = useReadContracts({
    contracts: existingPoolContracts,
    query: { enabled: existingPoolContracts.length > 0 },
  });

  const liquidityByTier = useMemo(() => {
    const map: (bigint | undefined)[] = FEE_TIERS.map(() => undefined);
    let cursor = 0;
    poolAddresses.forEach((addr, i) => {
      if (!addr) return;
      const r = liquidityResults?.[cursor];
      map[i] = r?.status === "success" ? (r.result as bigint) : undefined;
      cursor++;
    });
    return map;
  }, [poolAddresses, liquidityResults]);

  const activeFeeTier = FEE_TIERS[feeIndex];
  const activePoolAddress = poolAddresses[feeIndex];
  const poolExists = !!activePoolAddress;

  const { data: slot0, refetch: refetchSlot0 } = useReadContract({
    address: activePoolAddress,
    abi: poolAbi,
    functionName: "slot0",
    chainId: chainConfig?.chainId,
    query: { enabled: !!activePoolAddress, refetchInterval: 8000 },
  });
  const currentTick = slot0 ? slot0[1] : undefined;

  // Live pool price, in the same "project-tokens-per-1-ETH" convention the
  // min/max/single price fields use — this is the reference line on every slider.
  const currentPrice = useMemo(() => {
    if (currentTick === undefined) return undefined;
    const ratio = tickToPrice(currentTick);
    const p = ratioToHumanPrice(ratio, decimals0, decimals1, wethIsToken0);
    return Number.isFinite(p) && p > 0 ? p : undefined;
  }, [currentTick, decimals0, decimals1, wethIsToken0]);

  // Converts a human "project-tokens-per-1-ETH" price into the raw token1/token0
  // ratio the protocol actually uses, adjusted for each token's own decimals.
  const humanPriceToRatio = (priceInput: number) => {
    const ratio = wethIsToken0 ? priceInput : 1 / priceInput;
    return ratio * 10 ** (decimals0 - decimals1);
  };

  // Tuning a range by price alone means mentally converting to "what market
  // cap does this bound represent" every time — showing MC directly next to
  // each bound is the whole point of a range in practice. `price` here is
  // "project tokens per 1 ETH", so 1 token = 1/price ETH and MC = supply/price.
  const { data: prices } = useTokenPrices(
    chainConfig ? [{ address: chainConfig.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any] : []
  );
  const wethUsdPrice = chainConfig ? prices?.[chainConfig.wethAddress.toLowerCase()] : undefined;

  const mcAtPrice = (price: number | undefined): number | undefined => {
    if (!price || !Number.isFinite(price) || price <= 0) return undefined;
    return PROJECT_SUPPLY / price; // ETH
  };
  const formatMc = (price: number | undefined): string => {
    const ethMc = mcAtPrice(price);
    if (ethMc === undefined) return "";
    return wethUsdPrice ? `$${formatNumber(ethMc * wethUsdPrice, 0)} MC` : `${formatNumber(ethMc, 2)} ${chainConfig?.nativeCurrencyLabel} MC`;
  };

  // Seed the min/max/single fields from the live price the first time a pool
  // with a readable price becomes available, so the slider isn't sitting on
  // an empty domain before the user touches anything.
  useEffect(() => {
    if (currentPrice === undefined) return;
    if (rangeMode === "custom" && !minPrice && !maxPrice) {
      setMinPrice(formatPriceInput(currentPrice / 2));
      setMaxPrice(formatPriceInput(currentPrice * 2));
    }
    if (rangeMode === "single" && !singlePrice) {
      setSinglePrice(formatPriceInput(currentPrice * 2));
    }
  }, [currentPrice, rangeMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Full-range and custom (two-sided) positions have a fixed amount0:amount1
  // ratio for any given tick range + current price — typing one side can
  // derive the other automatically instead of leaving the user to compute
  // it themselves. Single-sided mode is excluded: its whole point is
  // depositing only one side, so there's no "other side" to fill in.
  const tickRangeForAutoCompute = (): { tickLower: number; tickUpper: number } | null => {
    const spacing = activeFeeTier.tickSpacing;
    if (rangeMode === "full") return fullRangeTicks(spacing);
    if (rangeMode === "custom") {
      const fullBounds = fullRangeTicks(spacing);
      let tA: number, tB: number;
      if (minAtInfinity) {
        tA = fullBounds.tickLower;
      } else {
        const a = parseFloat(minPrice);
        if (!Number.isFinite(a) || a <= 0) return null;
        tA = priceToTick(humanPriceToRatio(a), spacing);
      }
      if (maxAtInfinity) {
        tB = fullBounds.tickUpper;
      } else {
        const b = parseFloat(maxPrice);
        if (!Number.isFinite(b) || b <= 0) return null;
        tB = priceToTick(humanPriceToRatio(b), spacing);
      }
      return { tickLower: Math.min(tA, tB), tickUpper: Math.max(tA, tB) };
    }
    return null;
  };

  const autoComputeOtherSide = (editedIsToken: boolean, rawValue: string) => {
    if (!slot0 || !validProjectToken) return;
    const ticks = tickRangeForAutoCompute();
    if (!ticks) return;

    let knownAmount: bigint;
    try {
      knownAmount = rawValue ? parseUnits(rawValue, editedIsToken ? validProjectToken.decimals : 18) : 0n;
    } catch {
      return;
    }
    if (knownAmount === 0n) {
      if (editedIsToken) setAmountEth("");
      else setAmountToken("");
      return;
    }

    const knownIsAmount0 = editedIsToken ? !wethIsToken0 : wethIsToken0;
    const sqrtPa = priceToSqrtPriceX96(tickToPrice(ticks.tickLower));
    const sqrtPb = priceToSqrtPriceX96(tickToPrice(ticks.tickUpper));
    const { amount0, amount1 } = amountsForLiquidityGivenOneSide(knownAmount, knownIsAmount0, slot0[0], sqrtPa, sqrtPb);

    if (editedIsToken) {
      const ethResult = wethIsToken0 ? amount0 : amount1;
      setAmountEth(ethResult > 0n ? formatInputAmount(ethResult, 18, 8) : "");
    } else {
      const tokenResult = wethIsToken0 ? amount1 : amount0;
      setAmountToken(tokenResult > 0n ? formatInputAmount(tokenResult, validProjectToken.decimals, 8) : "");
    }
  };

  const parsedProjectAmount = useMemo(() => {
    try { return amountToken && validProjectToken ? parseUnits(amountToken, validProjectToken.decimals) : 0n; } catch { return 0n; }
  }, [amountToken, validProjectToken]);
  const parsedEthAmount = useMemo(() => {
    try { return amountEth ? parseUnits(amountEth, 18) : 0n; } catch { return 0n; }
  }, [amountEth]);

  const amount0Desired = wethIsToken0 ? parsedEthAmount : parsedProjectAmount;
  const amount1Desired = wethIsToken0 ? parsedProjectAmount : parsedEthAmount;

  // Which raw side (token0/token1) single-sided mode is actually depositing —
  // used both to build the mint's tick range and to clamp the slider domain.
  const depositingToken0Single = (singleSide === "token" && !wethIsToken0) || (singleSide === "eth" && wethIsToken0);

  // Single-sided's NEAR edge is never user-editable — it's always pinned to
  // one tick spacing away from today's price (see handleAddLiquidity below).
  // "Far bound price" only ever sets the OTHER edge; shown here so that's
  // obvious instead of the field looking like an unexplained lone number.
  const nearBoundPrice = useMemo(() => {
    if (currentTick === undefined) return undefined;
    const spacing = activeFeeTier.tickSpacing;
    const cur = nearestUsableTick(currentTick, spacing);
    const nearTick = depositingToken0Single ? cur + spacing : cur - spacing;
    const p = ratioToHumanPrice(tickToPrice(nearTick), decimals0, decimals1, wethIsToken0);
    return Number.isFinite(p) && p > 0 ? p : undefined;
  }, [currentTick, activeFeeTier, depositingToken0Single, decimals0, decimals1, wethIsToken0]);

  // --- Platform fee (read live from the router rather than hardcoding it) ---
  const { data: liquidityFeeBpsRaw } = useReadContract({
    address: chainConfig?.liquidityFeeRouterAddress,
    abi: liquidityFeeRouterAbi,
    functionName: "liquidityFeeBps",
    chainId: chainConfig?.chainId,
    query: { enabled: !!chainConfig },
  });
  const feeBps = liquidityFeeBpsRaw ?? 30n;
  const ethFeeAmount = (parsedEthAmount * feeBps) / 10000n;
  const tokenFeeAmount = (parsedProjectAmount * feeBps) / 10000n;

  // --- Approve project token to the LiquidityFeeRouter (it pulls funds via
  // transferFrom before forwarding the net amount into the NFPM) ---
  const { data: erc20Allowance, refetch: refetchAllowance } = useReadContract({
    address: validProjectToken?.address,
    abi: erc20Abi,
    functionName: "allowance",
    args: address && chainConfig ? [address, chainConfig.liquidityFeeRouterAddress] : undefined,
    chainId: chainConfig?.chainId,
    query: { enabled: !!address && !!validProjectToken && !!chainConfig },
  });
  const needsApproval = parsedProjectAmount > 0n && (erc20Allowance ?? 0n) < parsedProjectAmount;

  const { writeContract: approve, data: approveHash, isPending: isApproving } = useWriteContractOnChain();
  const { isSuccess: approveSuccess } = useWaitForTransactionReceipt({ hash: approveHash, query: { enabled: !!approveHash } });
  useEffect(() => { if (approveSuccess) refetchAllowance(); }, [approveSuccess]);

  const handleApprove = () => {
    if (!validProjectToken || !chainConfig) return;
    approve({
      address: validProjectToken.address, abi: erc20Abi, functionName: "approve",
      args: [chainConfig.liquidityFeeRouterAddress, 2n ** 256n - 1n],
      chainId: chainConfig.chainId,
    });
  };

  // --- Initialize pool (if this tier doesn't exist yet) ---
  const { writeContract: initPool, data: initHash, isPending: isInitializing } = useWriteContractOnChain();
  const { isSuccess: initSuccess } = useWaitForTransactionReceipt({ hash: initHash, query: { enabled: !!initHash } });
  useEffect(() => { if (initSuccess) refetchSlot0(); }, [initSuccess]);

  const handleInitPool = () => {
    if (!chainConfig || !token0Addr || !token1Addr || !startPrice) return;
    const ratio = humanPriceToRatio(parseFloat(startPrice));
    const sqrtPriceX96 = priceToSqrtPriceX96(ratio);
    initPool({
      address: chainConfig.positionManagerAddress,
      abi: positionManagerAbi,
      functionName: "createAndInitializePoolIfNecessary",
      args: [token0Addr, token1Addr, activeFeeTier.fee, sqrtPriceX96],
      chainId: chainConfig.chainId,
    });
  };

  // --- Mint position (through the fee router, net-of-fee amounts) ---
  const { writeContract: mint, data: mintHash, isPending: isMinting } = useWriteContractOnChain();
  const { isLoading: isConfirmingMint, isSuccess: mintSuccess } = useWaitForTransactionReceipt({ hash: mintHash });

  useEffect(() => {
    if (mintSuccess && chainConfig && token0Addr && token1Addr) {
      maybeClaimLpFees(chainConfig, token0Addr, token1Addr);
    }
  }, [mintSuccess, mintHash]);

  // Every position for this pair, any fee tier — not gated on poolExists for
  // the currently-selected tier, since a wallet could hold a position from a
  // different tier than whichever tab happens to be active right now.
  const { positions: lpPositions, refetch: refetchLpPositions } = useLpPositions(
    chainConfig, address, token0Addr, token1Addr
  );
  useEffect(() => {
    if (mintSuccess) refetchLpPositions();
  }, [mintSuccess]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAddLiquidity = () => {
    if (!chainConfig || !token0Addr || !token1Addr || !address || currentTick === undefined) return;

    let tickLower: number, tickUpper: number;
    const spacing = activeFeeTier.tickSpacing;

    const fullBounds = fullRangeTicks(spacing);

    if (rangeMode === "full") {
      ({ tickLower, tickUpper } = fullBounds);
    } else if (rangeMode === "custom") {
      // A slider pushed all the way to an edge means "no bound on this
      // side" — the protocol's actual min/max tick, not a price derived
      // from whatever the current zoom level happens to reach.
      if (minAtInfinity) {
        tickLower = fullBounds.tickLower;
      } else {
        tickLower = priceToTick(humanPriceToRatio(parseFloat(minPrice)), spacing);
      }
      if (maxAtInfinity) {
        tickUpper = fullBounds.tickUpper;
      } else {
        tickUpper = priceToTick(humanPriceToRatio(parseFloat(maxPrice)), spacing);
      }
      if (tickLower > tickUpper) [tickLower, tickUpper] = [tickUpper, tickLower];
    } else {
      // Single-sided: place the whole range on one side of the current tick.
      // Depositing only token0 -> range must sit ABOVE current price.
      // Depositing only token1 -> range must sit BELOW current price.
      const cur = nearestUsableTick(currentTick, spacing);
      if (depositingToken0Single) {
        tickLower = cur + spacing;
        tickUpper = singleAtInfinity
          ? fullBounds.tickUpper
          : Math.max(priceToTick(humanPriceToRatio(parseFloat(singlePrice)), spacing), tickLower + spacing);
      } else {
        tickUpper = cur - spacing;
        tickLower = singleAtInfinity
          ? fullBounds.tickLower
          : Math.min(priceToTick(humanPriceToRatio(parseFloat(singlePrice)), spacing), tickUpper - spacing);
      }
    }

    // For single-sided, zero out whichever side isn't actually being deposited,
    // regardless of what's typed in that field — a mismatched amount on the
    // wrong side of an out-of-range position would just revert.
    let amt0 = amount0Desired;
    let amt1 = amount1Desired;
    if (rangeMode === "single") {
      if (depositingToken0Single) amt1 = 0n; else amt0 = 0n;
    }

    const slippageBps = BigInt(Math.floor((100 - slippage) * 100));
    const amount0Min = (amt0 * slippageBps) / 10000n;
    const amount1Min = (amt1 * slippageBps) / 10000n;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 60 * 20);
    const ethValue = wethIsToken0 ? amt0 : amt1; // gross amount — router skims its fee out of this itself

    mint({
      address: chainConfig.liquidityFeeRouterAddress,
      abi: liquidityFeeRouterAbi,
      functionName: "mintWithFee",
      args: [
        {
          token0: token0Addr, token1: token1Addr, fee: activeFeeTier.fee,
          tickLower, tickUpper,
          amount0Desired: amt0, amount1Desired: amt1,
          amount0Min, amount1Min,
          recipient: address, deadline,
        },
        wethIsToken0,
      ],
      value: ethValue,
      chainId: chainConfig.chainId,
    });
  };

  if (!chainConfig) return null;

  // --- Slider domain + reference-line position, shared by custom & single UI ---
  const domainMin = currentPrice ? currentPrice / zoom : undefined;
  const domainMax = currentPrice ? currentPrice * zoom : undefined;
  const curPos = currentPrice && domainMin && domainMax ? posFromPos(currentPrice, domainMin, domainMax) : 500;
  function posFromPos(price: number, dMin: number, dMax: number) { return posFromPrice(price, dMin, dMax); }

  const minPos = minAtInfinity ? 0 : domainMin && domainMax && minPrice ? posFromPrice(parseFloat(minPrice) || domainMin, domainMin, domainMax) : 250;
  const maxPos = maxAtInfinity ? 1000 : domainMin && domainMax && maxPrice ? posFromPrice(parseFloat(maxPrice) || domainMax, domainMin, domainMax) : 750;

  // Single-sided slider is clamped to only the valid half of the domain.
  const singleDomainMin = domainMin && domainMax ? (depositingToken0Single ? currentPrice! : domainMin) : undefined;
  const singleDomainMax = domainMin && domainMax ? (depositingToken0Single ? domainMax : currentPrice!) : undefined;
  const singlePos = singleAtInfinity
    ? (depositingToken0Single ? 1000 : 0)
    : singleDomainMin && singleDomainMax && singlePrice
    ? posFromPrice(parseFloat(singlePrice) || singleDomainMin, singleDomainMin, singleDomainMax)
    : 500;

  const sliderThumbClass =
    "absolute inset-0 w-full h-8 appearance-none bg-transparent pointer-events-none " +
    "[&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:appearance-none " +
    "[&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full " +
    "[&::-webkit-slider-thumb]:bg-silver [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-bg " +
    "[&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:mt-2 " +
    "[&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 " +
    "[&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-silver [&::-moz-range-thumb]:border-2 " +
    "[&::-moz-range-thumb]:border-bg [&::-moz-range-thumb]:cursor-pointer";

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-4">
        <div className="text-center mb-2">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Advanced · V3 liquidity</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Provide Liquidity</h1>
          <p className="text-muted text-sm mt-2">
            Add concentrated or full-range liquidity to any token's Uniswap V3 pool on {chainConfig.name}.
          </p>
        </div>
        <Panel>
          {!address && (
            <div className="text-center mb-5">
              <ConnectWalletButton size="lg" full />
              <p className="text-sm text-muted mt-3 inline-flex items-center gap-1.5">
                <Shield size={14} className="text-green" /> Secure connection. Your funds stay in your wallet.
              </p>
            </div>
          )}

          <div className={!address ? "opacity-40 pointer-events-none select-none" : ""}>
            <label className="text-sm text-muted block mb-1">Project token</label>
            <div className="mb-4">
              <TokenSelector chain={chainConfig} value={projectToken} onSelect={setProjectToken} variant="block" />
            </div>

            <label className="text-sm text-muted block mb-1">Fee tier</label>
            <div className="flex gap-2 mb-4">
              {FEE_TIERS.map((f, i) => {
                const liq = liquidityByTier[i];
                const exists = !!poolAddresses[i];
                return (
                  <button
                    key={f.fee}
                    onClick={() => setFeeIndex(i)}
                    className={`flex-1 px-3 py-2 rounded-full border text-xs flex flex-col items-center ${
                      i === feeIndex ? "border-silver bg-white/[0.06] text-chrome" : "border-line text-muted hover:border-silver"
                    }`}
                  >
                    <span>{f.label}</span>
                    <span className="text-[10px]">{!exists ? "no pool" : liq && liq > 0n ? "active" : "empty"}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {address && validProjectToken && !poolExists && (
            <div className="border border-line rounded-xl p-4 mb-4 space-y-3">
              <p className="text-sm text-ignite-lite">No pool exists at this fee tier. Initialize it:</p>
              <label className="text-sm text-muted block mb-1">
                Starting price ({validProjectToken.symbol} per {chainConfig.nativeCurrencyLabel})
              </label>
              <input
                className="w-full bg-bg-2 border border-line rounded-xl p-3 text-ink focus:border-silver outline-none"
                value={startPrice}
                onChange={(e) => setStartPrice(e.target.value)}
              />
              <Button onClick={handleInitPool} disabled={isInitializing || !startPrice} size="sm">
                {isInitializing ? "Initializing..." : "Initialize pool"}
              </Button>
            </div>
          )}

          {address && validProjectToken && poolExists && (
            <>
              {currentPrice !== undefined && (
                <p className="text-xs text-muted mb-3">
                  Current price: <span className="text-ignite-lite">{formatNumber(currentPrice, 8)}</span> {validProjectToken.symbol} per {chainConfig.nativeCurrencyLabel}
                  {" · "}<span className="text-ignite-lite">{formatMc(currentPrice)}</span>
                </p>
              )}

              <label className="text-sm text-muted block mb-1">Range</label>
              <div className="flex gap-2 mb-4">
                {(["full", "custom", "single"] as RangeMode[]).map((m) => (
                  <button
                    key={m}
                    onClick={() => { setRangeMode(m); setMinAtInfinity(false); setMaxAtInfinity(false); setSingleAtInfinity(false); }}
                    className={`px-3 py-1.5 rounded-full border text-xs capitalize ${rangeMode === m ? "border-silver text-chrome" : "border-line text-muted"}`}
                  >
                    {m === "single" ? "Single-sided" : m}
                  </button>
                ))}
              </div>

              {rangeMode === "custom" && (
                <div className="mb-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted">Zoom window</span>
                    <div className="flex gap-1">
                      {ZOOM_LEVELS.map((z) => (
                        <button
                          key={z}
                          onClick={() => setZoom(z)}
                          className={`px-2 py-0.5 rounded-full border text-[10px] ${zoom === z ? "border-silver text-chrome" : "border-line text-muted"}`}
                        >
                          ±{z}x
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-[11px] text-muted -mt-2">
                    Only changes how far the slider below can reach — ±{zoom}x means it spans from 1/{zoom}th up to {zoom}x
                    today's price. It doesn't move your Min/Max range; type exact values below if the slider can't reach them.
                  </p>

                  {domainMin !== undefined && domainMax !== undefined && (
                    <div className="relative h-8">
                      <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-1.5 rounded-full bg-bg-2" />
                      <div
                        className="absolute top-1/2 -translate-y-1/2 h-1.5 rounded-full bg-silver/60"
                        style={{ left: `${minPos / 10}%`, right: `${100 - maxPos / 10}%` }}
                      />
                      <div
                        className="absolute top-0 bottom-0 w-px bg-ink/70"
                        style={{ left: `${curPos / 10}%` }}
                        title="Current price"
                      />
                      <input
                        type="range" min={0} max={1000} value={minPos}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setMinAtInfinity(v <= 0);
                          if (v > 0) setMinPrice(formatPriceInput(priceFromPos(v, domainMin, domainMax)));
                        }}
                        className={sliderThumbClass}
                      />
                      <input
                        type="range" min={0} max={1000} value={maxPos}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setMaxAtInfinity(v >= 1000);
                          if (v < 1000) setMaxPrice(formatPriceInput(priceFromPos(v, domainMin, domainMax)));
                        }}
                        className={sliderThumbClass}
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-sm text-muted block mb-1">Min price</label>
                      <input
                        className="w-full bg-bg-2 border border-line rounded-xl p-3 text-ink focus:border-silver outline-none"
                        value={minAtInfinity ? "0" : minPrice}
                        onChange={(e) => { setMinAtInfinity(false); setMinPrice(e.target.value); }}
                      />
                      <p className="text-[11px] text-muted mt-1">{minAtInfinity ? "No lower bound" : formatMc(parseFloat(minPrice))}</p>
                    </div>
                    <div>
                      <label className="text-sm text-muted block mb-1">Max price</label>
                      <input
                        className="w-full bg-bg-2 border border-line rounded-xl p-3 text-ink focus:border-silver outline-none"
                        value={maxAtInfinity ? "∞" : maxPrice}
                        onChange={(e) => { setMaxAtInfinity(false); setMaxPrice(e.target.value); }}
                      />
                      <p className="text-[11px] text-muted mt-1">{maxAtInfinity ? "No upper bound (infinite MC)" : formatMc(parseFloat(maxPrice))}</p>
                    </div>
                  </div>
                </div>
              )}

              {rangeMode === "single" && (
                <div className="mb-4 space-y-3">
                  <div className="flex gap-2">
                    <button
                      onClick={() => { setSingleSide("token"); setAmountEth(""); setSingleAtInfinity(false); }}
                      className={`px-3 py-1.5 rounded-full border text-xs ${singleSide === "token" ? "border-silver text-chrome" : "border-line text-muted"}`}
                    >
                      {validProjectToken.symbol} only
                    </button>
                    <button
                      onClick={() => { setSingleSide("eth"); setAmountToken(""); setSingleAtInfinity(false); }}
                      className={`px-3 py-1.5 rounded-full border text-xs ${singleSide === "eth" ? "border-silver text-chrome" : "border-line text-muted"}`}
                    >
                      {chainConfig.nativeCurrencyLabel} only
                    </button>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted">Zoom window</span>
                    <div className="flex gap-1">
                      {ZOOM_LEVELS.map((z) => (
                        <button
                          key={z}
                          onClick={() => setZoom(z)}
                          className={`px-2 py-0.5 rounded-full border text-[10px] ${zoom === z ? "border-silver text-chrome" : "border-line text-muted"}`}
                        >
                          ±{z}x
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-[11px] text-muted -mt-2">
                    Only changes how far the slider below can reach — ±{zoom}x means it spans from 1/{zoom}th up to {zoom}x
                    today's price. It doesn't move the far bound itself; type an exact value below if the slider can't reach it.
                  </p>

                  {singleDomainMin !== undefined && singleDomainMax !== undefined && (
                    <div className="relative h-8">
                      <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-1.5 rounded-full bg-bg-2" />
                      <div
                        className="absolute top-1/2 -translate-y-1/2 h-1.5 rounded-full bg-silver/60"
                        style={
                          depositingToken0Single
                            ? { left: "0%", right: `${100 - singlePos / 10}%` }
                            : { left: `${singlePos / 10}%`, right: "0%" }
                        }
                      />
                      <div className="absolute top-0 bottom-0 w-px bg-ink/70" style={{ left: depositingToken0Single ? "0%" : "100%" }} title="Current price" />
                      <input
                        type="range" min={0} max={1000} value={singlePos}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          const atEdge = depositingToken0Single ? v >= 1000 : v <= 0;
                          setSingleAtInfinity(atEdge);
                          if (!atEdge) setSinglePrice(formatPriceInput(priceFromPos(v, singleDomainMin, singleDomainMax)));
                        }}
                        className={sliderThumbClass}
                      />
                    </div>
                  )}

                  <label className="text-sm text-muted block mb-1">
                    Far bound price ({validProjectToken.symbol} per {chainConfig.nativeCurrencyLabel})
                  </label>
                  <p className="text-[11px] text-muted mb-1">
                    Your range always starts right at today's price automatically
                    {nearBoundPrice !== undefined && <> (≈ {formatNumber(nearBoundPrice, 8)})</>} — drag the slider above
                    (use Zoom window to widen its reach) to set how far it extends beyond that. Push it all the way to
                    the edge for no bound at all (infinite max market cap).
                  </p>
                  <div className="w-full bg-bg-2 border border-line rounded-xl p-3 text-ink font-mono text-sm">
                    {singleAtInfinity ? "∞" : singlePrice ? formatNumber(parseFloat(singlePrice), 8) : "—"}
                  </div>
                  <p className="text-[11px] text-muted mt-1">
                    {singleAtInfinity ? "No bound (infinite max market cap)" : formatMc(singlePrice ? parseFloat(singlePrice) : undefined)}
                  </p>
                </div>
              )}

              <label className="text-sm text-muted block mb-1">{chainConfig.nativeCurrencyLabel} amount</label>
              <input
                className="w-full bg-bg-2 border border-line rounded-xl p-3 mb-3 text-ink focus:border-silver outline-none disabled:opacity-40"
                value={amountEth}
                onChange={(e) => { setAmountEth(e.target.value); autoComputeOtherSide(false, e.target.value); }}
                disabled={rangeMode === "single" && singleSide === "token"}
              />

              <label className="text-sm text-muted block mb-1">{validProjectToken.symbol} amount</label>
              <input
                className="w-full bg-bg-2 border border-line rounded-xl p-3 mb-4 text-ink focus:border-silver outline-none disabled:opacity-40"
                value={amountToken}
                onChange={(e) => { setAmountToken(e.target.value); autoComputeOtherSide(true, e.target.value); }}
                disabled={rangeMode === "single" && singleSide === "eth"}
              />
              {(rangeMode === "full" || rangeMode === "custom") && (
                <p className="text-[11px] text-muted -mt-3 mb-4">
                  Filling in one side computes the matching amount for the other automatically, based on the current price and this range.
                </p>
              )}

              <div className="mb-4"><SlippageSettings slippage={slippage} setSlippage={setSlippage} /></div>

              {(parsedEthAmount > 0n || parsedProjectAmount > 0n) && (
                <div className="text-xs text-muted mb-3 space-y-0.5">
                  <div>
                    Platform fee ({(Number(feeBps) / 100).toFixed(2)}%): {formatTokenAmount(ethFeeAmount, 18, 6)} {chainConfig.nativeCurrencyLabel}
                    {tokenFeeAmount > 0n && ` + ${formatTokenAmount(tokenFeeAmount, validProjectToken.decimals, 6)} ${validProjectToken.symbol}`}
                  </div>
                </div>
              )}

              {needsApproval ? (
                <Button onClick={handleApprove} disabled={isApproving}>
                  {isApproving ? "Approving..." : `Approve ${validProjectToken.symbol}`}
                </Button>
              ) : (
                <Button onClick={handleAddLiquidity} disabled={isMinting || isConfirmingMint}>
                  {isMinting || isConfirmingMint ? "Adding..." : "Add Liquidity"}
                </Button>
              )}

              {mintSuccess && <p className="text-green-lite text-sm mt-3">Liquidity added. Position NFT minted.</p>}
            </>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-6 pt-5 border-t border-line text-center">
            {TRUST_FEATURES.map((f, i) => (
              <div key={f.label}>
                <f.icon className="mx-auto mb-1.5 text-ignite" size={20} strokeWidth={2} />
                <div className="text-[11px] uppercase tracking-wide font-bold text-ignite-lite">{f.label}</div>
                <div className="text-[11px] text-muted mt-0.5">{i === 3 ? `${f.sub} on ${chainConfig.name}` : f.sub}</div>
              </div>
            ))}
          </div>
        </Panel>

        {address && validProjectToken && token0Addr && token1Addr && lpPositions.length > 0 && (
          <Panel>
            <h2 className="font-display font-bold uppercase tracking-wide text-sm mb-3">
              Your {validProjectToken.symbol} / {chainConfig.nativeCurrencyLabel} positions
            </h2>
            <div className="space-y-3">
              {lpPositions.map((p) => (
                <LpPositionCard
                  key={p.tokenId.toString()}
                  chain={chainConfig}
                  position={p}
                  token0={token0Addr as `0x${string}`}
                  token1={token1Addr as `0x${string}`}
                  decimals0={decimals0}
                  decimals1={decimals1}
                  wethIsToken0={wethIsToken0}
                  projectSymbol={validProjectToken.symbol}
                  wethUsdPrice={wethUsdPrice}
                  onCollected={refetchLpPositions}
                />
              ))}
            </div>
          </Panel>
        )}

        {!address && (
          <p className="text-center text-xs text-muted inline-flex items-center gap-1.5 justify-center w-full">
            <Lock size={12} className="text-green" /> Connect your wallet to get started. Your funds never leave your wallet.
          </p>
        )}
      </main>
    </PageChrome>
  );
}
