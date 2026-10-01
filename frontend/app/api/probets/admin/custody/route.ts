// What custody holds, in ETH, against what it owes, in ETH.
//
// This is the reconciliation view: nothing on-chain enforces PROBETS
// balances, so the only thing that would ever reveal a shortfall is comparing
// the wallet's real ETH against the ledger's own total. Both sides are ETH, so
// a move in the ETH price can never open or close a gap here.
//
// It also drives the operator's two jobs until Plan 2b automates them:
//   CONVERT — a deposit in another token, sold to ETH by the operator, is
//   credited to its depositor exactly the ETH the sale returned.
//   FEE SWEEP — the platform's accrued ETH sent to the fee wallet.
// Neither is performed here; this app holds no key that can spend custody.
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, formatUnits, parseAbi } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { verifyAdmin, verifyAdminAction, AdminAction } from "@/lib/adminAuth";
import { probetsDb, custodialAddress } from "@/lib/probets/db";
import { fetchDexPrice } from "@/lib/probets/pricing";
import { roundEth, weiToEth } from "@/lib/probets/odds";
import { toGwei, transfersOf, tokenSoldFrom, ethInflowWei } from "@/lib/probets/proof";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

export async function GET(req: NextRequest) {
  const wallet = req.headers.get("x-admin-wallet") ?? "";
  const signature = req.headers.get("x-admin-signature") ?? "";
  const timestamp = Number(req.headers.get("x-admin-timestamp") ?? 0);
  const chainId = Number(req.nextUrl.searchParams.get("chainId") ?? 0);

  const chain = getChainConfigByChainId(chainId);
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  if (chain.isTestnet) return NextResponse.json({ error: "PROBETS runs on mainnet only." }, { status: 400 });

  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const dataUpdatedAt = new Date().toISOString();

  const problems: string[] = [];

  // --- What the ledger says is owed, in ETH --------------------------------
  const [owedRes, pendingRes, recentRes, actionsRes] = await Promise.all([
    probetsDb.rpc("probets_custody_owed"),
    probetsDb
      .from("probets_deposits")
      .select("id, wallet_address, token_address, token_symbol, token_amount, created_at")
      .eq("status", "pending_conversion")
      .order("created_at", { ascending: true }),
    probetsDb
      .from("probets_deposits")
      .select("id, token_symbol, token_amount, eth_credited, conversion_tx_hash, credited_at")
      .eq("status", "converted")
      .order("credited_at", { ascending: false })
      .limit(20),
    probetsDb.from("probets_treasury_actions").select("*").order("created_at", { ascending: false }).limit(30),
  ]);

  const owedError = owedRes.error ?? pendingRes.error ?? recentRes.error ?? actionsRes.error;
  if (owedError) return NextResponse.json({ error: owedError.message }, { status: 500 });

  const owed = owedRes.data as any;
  const owedToUsersEth = Number(owed?.owed_to_players ?? 0);
  const platformFeesEth = Number(owed?.platform_fees ?? 0);
  const openStakesEth = Number(owed?.open_stakes ?? 0);
  const pendingWithdrawalsEth = Number(owed?.pending_withdrawals ?? 0);
  // Summed in whole gwei: a float sum of four ETH figures is off by a few ulps,
  // and a balanced book would then read as a shortfall about one time in seven.
  const requiredEth = Number(toGwei(owedToUsersEth) + toGwei(platformFeesEth) + toGwei(openStakesEth) + toGwei(pendingWithdrawalsEth)) / 1e9;

  const pendingConversions = (pendingRes.data ?? []).map((d: any) => ({
    id: d.id,
    wallet: d.wallet_address,
    tokenAddress: d.token_address,
    tokenSymbol: d.token_symbol,
    tokenAmount: Number(d.token_amount),
    createdAt: d.created_at,
  }));
  const recentConversions = (recentRes.data ?? []).map((d: any) => ({
    id: d.id,
    tokenSymbol: d.token_symbol,
    tokenAmount: Number(d.token_amount),
    ethCredited: Number(d.eth_credited),
    conversionTxHash: d.conversion_tx_hash,
    creditedAt: d.credited_at,
  }));

  const ethPrice = await fetchDexPrice(chain, chain.wethAddress);
  const ethUsd = ethPrice?.priceUsd ?? null;

  const custodial = custodialAddress();
  if (!custodial) {
    return NextResponse.json({
      custodialAddress: null,
      feeWallet: chain.platformFeeRecipient,
      heldEth: null,
      otherHoldings: [],
      owedToUsersEth,
      platformFeesEth,
      openStakesEth,
      pendingWithdrawalsEth,
      requiredEth,
      surplusEth: null,
      pendingConversions,
      recentConversions,
      actions: actionsRes.data ?? [],
      ethUsd,
      dataUpdatedAt,
      problems: ["No PROBETS wallet is configured, so there is nothing to reconcile against."],
    });
  }

  // --- What custody holds: ETH (native + WETH) counts; the rest is listed --
  const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });
  let heldEth: number | null = 0;
  try {
    const [nativeWei, wethWei] = await Promise.all([
      client.getBalance({ address: custodial }),
      client.readContract({ address: chain.wethAddress, abi: ERC20_ABI, functionName: "balanceOf", args: [custodial] }) as Promise<bigint>,
    ]);
    heldEth = weiToEth(nativeWei + wethWei);
  } catch (err: any) {
    heldEth = null;
    problems.push(`Couldn't read the ETH balance: ${err?.message ?? "RPC error"}`);
  }

  // Tokens waiting for conversion are held, but they are not ETH yet: shown
  // with an estimate, never counted as cover for what is owed.
  const tokens = [...new Set(pendingConversions.map((p) => String(p.tokenAddress).toLowerCase()))];
  const otherHoldings: { address: string; symbol: string; amount: number; valueEth: number | null }[] = [];
  for (const token of tokens) {
    try {
      const [raw, decimals] = await Promise.all([
        client.readContract({ address: token as `0x${string}`, abi: ERC20_ABI, functionName: "balanceOf", args: [custodial] }) as Promise<bigint>,
        client.readContract({ address: token as `0x${string}`, abi: ERC20_ABI, functionName: "decimals" }) as Promise<number>,
      ]);
      const amount = Number(formatUnits(raw, decimals));
      const price = await fetchDexPrice(chain, token);
      const symbol = pendingConversions.find((p) => String(p.tokenAddress).toLowerCase() === token)?.tokenSymbol ?? "token";
      otherHoldings.push({
        address: token,
        symbol,
        amount,
        valueEth: price && ethUsd ? roundEth((amount * price.priceUsd) / ethUsd) : null,
      });
    } catch {
      problems.push(`Couldn't read the balance of ${token}.`);
    }
  }

  return NextResponse.json({
    custodialAddress: custodial,
    feeWallet: chain.platformFeeRecipient,
    heldEth,
    otherHoldings,
    owedToUsersEth,
    platformFeesEth,
    openStakesEth,
    pendingWithdrawalsEth,
    requiredEth,
    surplusEth: heldEth === null ? null : Number(toGwei(heldEth) - toGwei(requiredEth)) / 1e9,
    pendingConversions,
    recentConversions,
    actions: actionsRes.data ?? [],
    ethUsd,
    dataUpdatedAt,
    problems,
  });
}

/** Record a conversion or a fee sweep an operator has already made, with on-chain proof. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, chainId, kind, depositId, ethAmount, txHash, note } = body ?? {};

  const chain = getChainConfigByChainId(chainId);
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  if (chain.isTestnet) return NextResponse.json({ error: "PROBETS runs on mainnet only." }, { status: 400 });

  const action: AdminAction = kind === "convert"
    ? { kind: "convert", depositId: Number(depositId), ethAmount: String(ethAmount), txHash: String(txHash) }
    : { kind: "fee_sweep", ethAmount: String(ethAmount), txHash: String(txHash) };

  if (!(await verifyAdminAction(wallet, signature, timestamp, action))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Record the transaction hash." }, { status: 400 });
  }

  const roundedEthAmount = roundEth(Number(ethAmount));
  if (!Number.isFinite(roundedEthAmount) || roundedEthAmount <= 0) {
    return NextResponse.json({ error: "How much ETH, exactly?" }, { status: 400 });
  }

  const custodial = custodialAddress();
  if (!custodial) {
    return NextResponse.json({ error: "No PROBETS wallet configured." }, { status: 503 });
  }

  // --- Verify on-chain proof: tx exists, succeeded, sent from custody ---
  const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });

  let receipt, tx;
  try {
    [receipt, tx] = await Promise.all([
      client.getTransactionReceipt({ hash: txHash as `0x${string}` }),
      client.getTransaction({ hash: txHash as `0x${string}` }),
    ]);
  } catch {
    return NextResponse.json({ error: "That transaction isn't on this chain yet." }, { status: 400 });
  }

  if (!receipt) return NextResponse.json({ error: "That transaction isn't on this chain yet." }, { status: 400 });
  if (!tx) return NextResponse.json({ error: "That transaction isn't on this chain yet." }, { status: 400 });

  if (receipt.status !== "success") {
    return NextResponse.json({ error: "That transaction failed on-chain." }, { status: 400 });
  }

  if (tx.from?.toLowerCase() !== custodial.toLowerCase()) {
    return NextResponse.json({ error: "That transaction was not sent from the PROBETS wallet." }, { status: 400 });
  }

  if (kind === "convert") {
    const depositIdNum = Number(depositId);
    if (!Number.isFinite(depositIdNum)) return NextResponse.json({ error: "Missing deposit" }, { status: 400 });

    // The credit must be exactly what the conversion returned, so it is tied to
    // the deposit it settles and capped at what the chain says came in. The
    // signature only proves an operator meant these numbers; this caps an
    // operator's mistake (or a reused hash) at the chain's truth.
    const { data: dep, error: depError } = await probetsDb
      .from("probets_deposits")
      .select("token_address, status")
      .eq("id", depositIdNum)
      .maybeSingle();
    if (depError) return NextResponse.json({ error: depError.message }, { status: 500 });
    if (!dep) return NextResponse.json({ error: "That deposit doesn't exist." }, { status: 404 });
    if (dep.status !== "pending_conversion" || !dep.token_address) {
      return NextResponse.json({ error: "That deposit isn't waiting for conversion." }, { status: 400 });
    }

    if (!tokenSoldFrom(receipt.logs ?? [], dep.token_address, custodial)) {
      return NextResponse.json(
        { error: "That transaction didn't sell this deposit's token from the PROBETS wallet." },
        { status: 400 }
      );
    }

    const inflowWei = ethInflowWei(receipt.logs ?? [], chain.wethAddress, custodial);
    const inflowGwei = inflowWei / 1_000_000_000n;
    if (inflowGwei <= 0n || toGwei(roundedEthAmount) > inflowGwei) {
      return NextResponse.json(
        { error: `The swap brought in ${weiToEth(inflowWei)} ETH; you can't credit more than that.` },
        { status: 400 }
      );
    }

    const { error } = await probetsDb.rpc("credit_probets_conversion", {
      p_deposit_id: depositIdNum,
      p_eth_amount: roundedEthAmount,
      p_conversion_tx_hash: txHash,
      p_operator: wallet,
    });
    if (error) return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  if (kind === "fee_sweep") {
    const destination = chain.platformFeeRecipient;

    // Verify the tx paid the fee wallet: either native transfer or WETH Transfer log
    const isNativePay = tx.to?.toLowerCase() === destination.toLowerCase() && (tx.value ?? 0n) > 0n;
    const hasWethLog = isNativePay ? false : transfersOf(receipt.logs ?? [], chain.wethAddress).some(
      (t) => t.from === custodial.toLowerCase() && t.to === destination.toLowerCase() && t.value > 0n
    );

    if (!isNativePay && !hasWethLog) {
      return NextResponse.json({ error: "That transaction didn't pay the fee wallet." }, { status: 400 });
    }

    const { data, error } = await probetsDb.rpc("record_probets_fee_sweep", {
      p_eth_amount: roundedEthAmount,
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
