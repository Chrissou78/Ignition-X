// What the custodial wallet is actually holding, against what it owes.
//
// This is the reconciliation view, and the most important screen in PROBETS:
// nothing on-chain enforces the balances, so the only thing that would ever
// reveal a shortfall is comparing a real wallet reading against the ledger's
// own total. Both sides are computed here, fresh, on every load.
//
// It also drives the two operator jobs:
//   LIQUIFY — deposited tokens sitting in the wallet, listed with what they
//   are worth, so they can be sold down to ETH. Selling changes what the
//   wallet holds, not what it owes, so recording one is an audit row only.
//   FEE SWEEP — the platform's own accrued cut, sent out to the fee wallet.
//   That does move the ledger, and record_probets_fee_sweep does both halves
//   in one transaction.
//
// Neither action is performed here. Nothing in this app holds a key that can
// spend the custodial wallet, which is the single most valuable property of
// the design and is not worth trading away for convenience.
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, formatEther, formatUnits, parseAbi, isAddress } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { verifyAdmin } from "@/lib/adminAuth";
import { probetsDb, custodialAddress, PLATFORM_LEDGER_ACCOUNT } from "@/lib/probets/db";
import { fetchDexPrice } from "@/lib/probets/pricing";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);

interface Holding {
  address: string | null; // null = the chain's own gas token
  symbol: string;
  amount: number;
  priceUsd: number | null;
  valueUsd: number | null;
  /** True for the assets payouts are actually made in. Anything else is what
   *  the liquify step exists to convert. */
  isPayoutAsset: boolean;
}

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
  const signature = req.nextUrl.searchParams.get("signature") ?? "";
  const timestamp = Number(req.nextUrl.searchParams.get("timestamp") ?? 0);
  const chainId = Number(req.nextUrl.searchParams.get("chainId") ?? 0);

  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  const chain = getChainConfigByChainId(chainId);
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const custodial = custodialAddress();

  // --- What the ledger says is owed ---------------------------------------
  const { data: balances, error: balanceError } = await probetsDb
    .from("probets_balances")
    .select("wallet_address, amount")
    .eq("asset", "USD");
  if (balanceError) return NextResponse.json({ error: balanceError.message }, { status: 500 });

  const rows = balances ?? [];
  const owedToUsers = rows
    .filter((b: any) => b.wallet_address !== PLATFORM_LEDGER_ACCOUNT)
    .reduce((sum: number, b: any) => sum + Number(b.amount), 0);
  const platformFees = Number(
    rows.find((b: any) => b.wallet_address === PLATFORM_LEDGER_ACCOUNT)?.amount ?? 0
  );

  const { data: actions } = await probetsDb
    .from("probets_treasury_actions")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(30);

  if (!custodial) {
    return NextResponse.json({
      custodialAddress: null,
      feeWallet: chain.platformFeeRecipient,
      holdings: [],
      heldUsd: null,
      owedToUsers,
      platformFees,
      custodyRequiredUsd: owedToUsers + platformFees,
      surplusUsd: null,
      actions: actions ?? [],
      problems: ["No custodial wallet is configured, so there is nothing to reconcile against."],
    });
  }

  // --- What the wallet is actually holding --------------------------------
  const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });
  const problems: string[] = [];
  const holdings: Holding[] = [];

  // Every token that could plausibly have been deposited: the launches, plus
  // USDG. WETH is included because a deposit could arrive wrapped.
  const { data: launches } = await probetsDb
    .from("launches")
    .select("token_address, symbol")
    .eq("chain_id", await chainRowId(chain.slug))
    .limit(200);

  const candidates: { address: `0x${string}`; symbol: string; isPayoutAsset: boolean }[] = [
    { address: chain.wethAddress, symbol: "WETH", isPayoutAsset: true },
    ...(chain.usdgAddress ? [{ address: chain.usdgAddress, symbol: "USDG", isPayoutAsset: true }] : []),
    ...(launches ?? []).map((l: any) => ({
      address: l.token_address as `0x${string}`,
      symbol: l.symbol as string,
      isPayoutAsset: false,
    })),
  ];

  // Native first — it is the asset most payouts are made in.
  try {
    const nativeWei = await client.getBalance({ address: custodial });
    const amount = Number(formatEther(nativeWei));
    const price = await fetchDexPrice(chain, chain.wethAddress);
    holdings.push({
      address: null,
      symbol: chain.nativeCurrencyLabel,
      amount,
      priceUsd: price?.priceUsd ?? null,
      valueUsd: price ? amount * price.priceUsd : null,
      isPayoutAsset: true,
    });
  } catch (err: any) {
    problems.push(`Couldn't read the native balance: ${err?.message ?? "RPC error"}`);
  }

  const settled = await Promise.allSettled(
    candidates.map(async (c) => {
      const raw = (await client.readContract({
        address: c.address,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [custodial],
      })) as bigint;
      if (raw === 0n) return null; // nothing held, nothing to show

      const decimals = (await client.readContract({
        address: c.address,
        abi: ERC20_ABI,
        functionName: "decimals",
      })) as number;
      const amount = Number(formatUnits(raw, decimals));
      const price = await fetchDexPrice(chain, c.address);
      return {
        address: c.address.toLowerCase(),
        symbol: c.symbol,
        amount,
        priceUsd: price?.priceUsd ?? null,
        valueUsd: price ? amount * price.priceUsd : null,
        isPayoutAsset: c.isPayoutAsset,
      } satisfies Holding;
    })
  );

  settled.forEach((r, i) => {
    if (r.status === "fulfilled") {
      if (r.value) holdings.push(r.value);
    } else {
      problems.push(`Couldn't read ${candidates[i].symbol}'s balance.`);
    }
  });

  // A holding we can't price can't be counted, and saying so is better than
  // quietly understating what the wallet holds.
  const unpriced = holdings.filter((h) => h.valueUsd === null);
  if (unpriced.length) {
    problems.push(
      `No price for ${unpriced.map((h) => h.symbol).join(", ")} — those aren't counted in the total below.`
    );
  }
  const heldUsd = holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
  const custodyRequiredUsd = owedToUsers + platformFees;

  return NextResponse.json({
    custodialAddress: custodial,
    feeWallet: chain.platformFeeRecipient,
    holdings: holdings.sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0)),
    heldUsd,
    owedToUsers,
    platformFees,
    custodyRequiredUsd,
    surplusUsd: heldUsd - custodyRequiredUsd,
    actions: actions ?? [],
    problems,
  });
}

/** Record a liquify or a fee sweep that an operator has already made. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, kind, txHash, note } = body ?? {};

  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Record the transaction hash." }, { status: 400 });
  }

  if (kind === "liquify") {
    const tokenAddress = String(body?.tokenAddress ?? "");
    if (!isAddress(tokenAddress)) return NextResponse.json({ error: "Invalid token" }, { status: 400 });

    const { error } = await probetsDb.from("probets_treasury_actions").insert({
      kind: "liquify",
      token_address: tokenAddress.toLowerCase(),
      token_symbol: String(body?.tokenSymbol ?? "").slice(0, 32) || null,
      token_amount: numberOrNull(body?.tokenAmount),
      eth_amount: numberOrNull(body?.ethAmount),
      usd_value: numberOrNull(body?.usdValue),
      tx_hash: txHash.toLowerCase(),
      operator: wallet,
      note: String(note ?? "").slice(0, 500) || null,
    });
    if (error) {
      // The unique (kind, tx_hash) is what stops the same sale being logged
      // twice, which would make the audit trail overstate what was sold.
      const message = error.code === "23505" ? "That sale is already recorded." : error.message;
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  }

  if (kind === "fee_sweep") {
    const usdValue = Number(body?.usdValue);
    if (!Number.isFinite(usdValue) || usdValue <= 0) {
      return NextResponse.json({ error: "How much, in dollars, was swept?" }, { status: 400 });
    }
    const destination = String(body?.destination ?? "");
    if (!isAddress(destination)) return NextResponse.json({ error: "Invalid destination" }, { status: 400 });

    const { data, error } = await probetsDb.rpc("record_probets_fee_sweep", {
      p_usd_value: Math.round(usdValue * 100) / 100,
      p_eth_amount: numberOrNull(body?.ethAmount),
      p_destination: destination,
      p_tx_hash: txHash.toLowerCase(),
      p_operator: wallet,
      p_note: String(note ?? "").slice(0, 500) || null,
    });
    if (error) {
      const message = error.message.includes("overdraw")
        ? "That's more than the fees that have actually accrued."
        : error.message.replace(/^.*probets: /, "");
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return NextResponse.json({ ok: true, id: data });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}

function numberOrNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function chainRowId(slug: string): Promise<number | null> {
  const { data } = await probetsDb.from("chains").select("id").eq("slug", slug).maybeSingle();
  return (data as any)?.id ?? null;
}
