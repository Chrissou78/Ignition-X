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
import { isAddress, createPublicClient, http, formatUnits, parseAbi } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { verifyAdmin } from "@/lib/adminAuth";
import { probetsDb, custodialAddress, PLATFORM_LEDGER_ACCOUNT } from "@/lib/probets/db";
import { fetchDexPrice } from "@/lib/probets/pricing";
import { roundEth, weiToEth } from "@/lib/probets/odds";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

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

  const problems: string[] = [];

  // --- What the ledger says is owed, in ETH --------------------------------
  const [balancesRes, pendingRes, recentRes, actionsRes] = await Promise.all([
    probetsDb.from("probets_balances").select("wallet_address, amount").eq("asset", "ETH"),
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
  const readError = balancesRes.error ?? pendingRes.error ?? recentRes.error ?? actionsRes.error;
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 });

  const rows = balancesRes.data ?? [];
  const owedToUsersEth = rows
    .filter((b: any) => b.wallet_address !== PLATFORM_LEDGER_ACCOUNT)
    .reduce((sum: number, b: any) => sum + Number(b.amount), 0);
  const platformFeesEth = Number(rows.find((b: any) => b.wallet_address === PLATFORM_LEDGER_ACCOUNT)?.amount ?? 0);
  const requiredEth = owedToUsersEth + platformFeesEth;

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
      requiredEth,
      surplusEth: null,
      pendingConversions,
      recentConversions,
      actions: actionsRes.data ?? [],
      ethUsd,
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
    requiredEth,
    surplusEth: heldEth === null ? null : heldEth - requiredEth,
    pendingConversions,
    recentConversions,
    actions: actionsRes.data ?? [],
    ethUsd,
    problems,
  });
}

/** Record a conversion or a fee sweep an operator has already made. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, kind, txHash, note } = body ?? {};

  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Record the transaction hash." }, { status: 400 });
  }

  const ethAmount = roundEth(Number(body?.ethAmount));
  if (!Number.isFinite(ethAmount) || ethAmount <= 0) {
    return NextResponse.json({ error: "How much ETH, exactly?" }, { status: 400 });
  }

  if (kind === "convert") {
    const depositId = Number(body?.depositId);
    if (!Number.isFinite(depositId)) return NextResponse.json({ error: "Missing deposit" }, { status: 400 });
    const { error } = await probetsDb.rpc("credit_probets_conversion", {
      p_deposit_id: depositId,
      p_eth_amount: ethAmount,
      p_conversion_tx_hash: txHash,
      p_operator: wallet,
    });
    if (error) return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  if (kind === "fee_sweep") {
    const destination = String(body?.destination ?? "");
    if (!isAddress(destination)) return NextResponse.json({ error: "Invalid destination" }, { status: 400 });
    const { data, error } = await probetsDb.rpc("record_probets_fee_sweep", {
      p_eth_amount: ethAmount,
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
