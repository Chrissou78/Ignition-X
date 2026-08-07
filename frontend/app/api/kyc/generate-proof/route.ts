// frontend/app/api/kyc/generate-proof/route.ts
// Signs an EIP-712 KYCProof the client then submits on-chain to
// KYCVerifier.registerWithProof. Deliberately requires status === "approved"
// server-side first — Qwilon's equivalent route signs a proof right at
// submission time, before any human review, which would let an applicant
// self-attest their own KYC level on-chain sight-unseen. Gating this on
// admin approval instead means the signature genuinely reflects a reviewed
// application, not just a claim.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { privateKeyToAccount } from "viem/accounts";
import { verifyMessage } from "viem";
import { getChainConfigByChainId } from "@/config/chains";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

const PROOF_VALIDITY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days — long enough to cover wallet/gas hiccups, short enough that a stale proof can't be replayed indefinitely

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { chainId, wallet, signature, timestamp, applicationId } = body;

  if (!chainId || !wallet || !signature || !timestamp || !applicationId) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }
  if (Math.abs(Date.now() - Number(timestamp)) > 5 * 60 * 1000) {
    return NextResponse.json({ error: "Signature expired" }, { status: 400 });
  }

  const chainConfig = getChainConfigByChainId(Number(chainId));
  if (!chainConfig) {
    return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  }

  let recovered: boolean;
  try {
    recovered = await verifyMessage({
      address: wallet as `0x${string}`,
      message: `HoodXchange KYC proof request\napplicationId:${applicationId}\ntimestamp:${timestamp}`,
      signature: signature as `0x${string}`,
    });
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  if (!recovered) {
    return NextResponse.json({ error: "Signature does not match wallet" }, { status: 403 });
  }

  const { data: application } = await supabaseAdmin
    .from("kyc_applications")
    .select("id, wallet_address, level, country_code, status")
    .eq("id", applicationId)
    .maybeSingle();

  if (!application || application.wallet_address.toLowerCase() !== (wallet as string).toLowerCase()) {
    return NextResponse.json({ error: "Application not found for this wallet" }, { status: 404 });
  }
  if (application.status !== "approved") {
    return NextResponse.json({ error: "Application has not been approved yet" }, { status: 403 });
  }

  const signerKey = process.env.KYC_VERIFIER_SIGNER_KEY;
  const verifierAddress = chainConfig.kycVerifierAddress;
  if (!signerKey || !verifierAddress) {
    return NextResponse.json({ error: "KYC verifier not configured on this chain" }, { status: 500 });
  }

  const account = privateKeyToAccount(signerKey as `0x${string}`);
  const expiry = Math.floor((Date.now() + PROOF_VALIDITY_MS) / 1000);
  const proof = {
    wallet: application.wallet_address as `0x${string}`,
    level: application.level as number,
    countryCode: (application.country_code ?? 0) as number,
    expiry: BigInt(expiry),
  };

  // Must match KYCVerifier.sol's manually-built domain byte-for-byte —
  // name/version are hardcoded there, not derived from chain config.
  const proofSignature = await account.signTypedData({
    domain: {
      name: "HoodXchange KYC Verifier",
      version: "1",
      chainId: chainConfig.chainId,
      verifyingContract: verifierAddress,
    },
    types: {
      KYCProof: [
        { name: "wallet", type: "address" },
        { name: "level", type: "uint8" },
        { name: "countryCode", type: "uint16" },
        { name: "expiry", type: "uint256" },
      ],
    },
    primaryType: "KYCProof",
    message: proof,
  });

  await supabaseAdmin
    .from("kyc_applications")
    .update({ proof_signature: proofSignature, proof_expiry: new Date(expiry * 1000).toISOString() })
    .eq("id", applicationId);

  return NextResponse.json({
    level: proof.level,
    countryCode: proof.countryCode,
    expiry,
    signature: proofSignature,
  });
}
