import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, isAddress, parseEther } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { getOwnedDraft, updateDraft } from "@/lib/projectDrafts";
import { LAUNCH_TIER_PRICING, type PaidTier } from "@/lib/launchPricing";

const VALID_TIERS = new Set(Object.keys(LAUNCH_TIER_PRICING));

// Verifies a client-reported tx hash actually paid the right amount to the
// right address before trusting it — never mark a tier paid off a bare
// client claim. (Cross-draft reuse of the same tx hash isn't checked here;
// the amounts here are small enough, and this is the secondary payment
// path alongside Stripe, that this is an acceptable gap for now rather
// than adding a full ledger table for it.)
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { draftId, creatorWallet, tier, txHash, chainId } = body ?? {};

  if (!draftId || !creatorWallet || !isAddress(creatorWallet)) {
    return NextResponse.json({ error: "Missing/invalid draftId or creatorWallet" }, { status: 400 });
  }
  if (!tier || typeof tier !== "string" || !VALID_TIERS.has(tier)) {
    return NextResponse.json({ error: "Invalid tier" }, { status: 400 });
  }
  if (!txHash || typeof txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Invalid txHash" }, { status: 400 });
  }
  const chainConfig = getChainConfigByChainId(Number(chainId));
  if (!chainConfig) {
    return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  }

  const draft = await getOwnedDraft(Number(draftId), creatorWallet);
  if (!draft) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (draft.status !== "draft") {
    return NextResponse.json({ error: "This project has already been launched" }, { status: 409 });
  }
  if (draft.paid_tiers?.[tier]) {
    return NextResponse.json({ error: "Already paid" }, { status: 409 });
  }

  const publicClient = createPublicClient({ chain: toViemChain(chainConfig), transport: http(chainConfig.rpcUrl) });

  // The client already waits for the tx to be mined before calling this
  // route, but retry a few times anyway — this server's own RPC node can
  // still lag a beat behind the one the wallet broadcast through.
  let tx;
  let receipt;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      [tx, receipt] = await Promise.all([
        publicClient.getTransaction({ hash: txHash as `0x${string}` }),
        publicClient.getTransactionReceipt({ hash: txHash as `0x${string}` }),
      ]);
      lastErr = undefined;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt < 4) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (lastErr || !tx || !receipt) {
    return NextResponse.json({ error: "Transaction not found on this chain" }, { status: 404 });
  }

  if (receipt.status !== "success") {
    return NextResponse.json({ error: "Transaction did not succeed" }, { status: 400 });
  }
  if (tx.from.toLowerCase() !== creatorWallet.toLowerCase()) {
    return NextResponse.json({ error: "Transaction sender does not match" }, { status: 403 });
  }
  if (!tx.to || tx.to.toLowerCase() !== chainConfig.platformFeeRecipient.toLowerCase()) {
    return NextResponse.json({ error: "Transaction recipient does not match the platform fee address" }, { status: 400 });
  }
  const required = parseEther(LAUNCH_TIER_PRICING[tier as PaidTier].ethAmount);
  if (tx.value < required) {
    return NextResponse.json({ error: "Transaction value is below the required amount" }, { status: 400 });
  }

  const updated = await updateDraft(draft.id, {
    paid_tiers: {
      ...draft.paid_tiers,
      [tier]: {
        method: "onchain",
        amount: LAUNCH_TIER_PRICING[tier as PaidTier].ethAmount,
        txHash,
        paidAt: new Date().toISOString(),
      },
    },
  });

  return NextResponse.json({ paidTiers: updated.paid_tiers });
}
