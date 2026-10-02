// Record a community takeover (CTO). The two on-chain steps — deploying a
// staking pool if the launch has none, and pointing the locked position's
// fees at it — are made by the admin's wallet from the console; this route
// only records the takeover, and only after reading the chain to confirm the
// fees really do go to the staking pool now. One-way: record_launch_cto
// refuses a launch that already has one.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createPublicClient, http } from "viem";
import { verifyAdminAction } from "@/lib/adminAuth";
import { getChainConfigByChainId, toViemChain, serverRpcUrl } from "@/config/chains";
import { launchFactoryAbi, feeLockerAbi } from "@/config/abis";
import { validateCtoRequest, ctoTargetCheck, positionMatchesToken } from "@/lib/cto";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp } = body ?? {};

  const v = validateCtoRequest(body);
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });

  // The reason is passed exactly as sent, not the trimmed copy: the admin's
  // signature covers whatever string the panel signed, and the panel signs the
  // same text it sends.
  if (!(await verifyAdminAction(wallet, signature, Number(timestamp), { kind: "cto", token: v.token, reason: String(body.reason) }))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const chain = getChainConfigByChainId(v.chainId);
  if (!chain || !chain.factoryAddress) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chain.slug).maybeSingle();
  if (!chainRow) return NextResponse.json({ error: "Unknown chain" }, { status: 400 });

  const { data: launch, error: launchError } = await supabaseAdmin
    .from("launches")
    .select("id, position_id, cto_at")
    .eq("chain_id", chainRow.id)
    .ilike("token_address", v.token)
    .maybeSingle();
  // A failed read is not "not found": until the CTO migration is applied the
  // cto_at column does not exist and this select errors, which must not look
  // like a missing launch.
  if (launchError) return NextResponse.json({ error: `Could not read the launch: ${launchError.message}` }, { status: 500 });
  if (!launch) return NextResponse.json({ error: "Launch not found" }, { status: 404 });
  if (launch.cto_at) return NextResponse.json({ error: "This project was already taken over." }, { status: 409 });
  if (launch.position_id === null || launch.position_id === undefined) {
    return NextResponse.json({ error: "This launch has no recorded position — handle this takeover manually." }, { status: 409 });
  }

  // The chain is the authority on where the fees go.
  const client = createPublicClient({ chain: toViemChain(chain), transport: http(serverRpcUrl(chain)) });
  let stakingPool: string;
  let position: readonly unknown[];
  try {
    const [pool, feeLocker] = await Promise.all([
      client.readContract({ address: chain.factoryAddress, abi: launchFactoryAbi, functionName: "stakingPoolOf", args: [v.token] }) as Promise<string>,
      client.readContract({ address: chain.factoryAddress, abi: launchFactoryAbi, functionName: "feeLocker" }) as Promise<`0x${string}`>,
    ]);
    stakingPool = pool;
    position = (await client.readContract({
      address: feeLocker, abi: feeLockerAbi, functionName: "positions", args: [BigInt(launch.position_id)],
    })) as readonly unknown[];
  } catch (err: any) {
    return NextResponse.json({ error: `Could not read the chain: ${err?.shortMessage ?? err?.message ?? String(err)}` }, { status: 502 });
  }
  // positions() outputs: nftTokenId, projectToken, weth, stakingPool, exists.
  const projectToken = String(position[1]);
  const target = String(position[3]);

  // Position ids can collide across factory generations, so the stored
  // position_id may name another token's position on this locker. Never record
  // a takeover off a position that is not this token's.
  if (!positionMatchesToken(projectToken, v.token)) {
    return NextResponse.json({ error: "This launch's position doesn't match its token — handle this takeover manually." }, { status: 409 });
  }

  const check = ctoTargetCheck(target, stakingPool);
  if (check === "no_pool") return NextResponse.json({ error: "This launch has no staking pool yet — deploy it first." }, { status: 409 });
  if (check === "not_pointed") return NextResponse.json({ error: "The fees do not point at the staking pool yet — switch them first." }, { status: 409 });

  const { data: ctoAt, error } = await supabaseAdmin.rpc("record_launch_cto", {
    p_chain_id: chainRow.id,
    p_token_address: v.token,
    p_reason: v.reason,
    p_admin_wallet: wallet,
    p_metadata: v.metadata,
  });
  if (error) {
    const msg = error.message.replace(/^.*cto: /, "");
    return NextResponse.json({ error: msg }, { status: /already taken over/.test(error.message) ? 409 : 400 });
  }
  return NextResponse.json({ ok: true, ctoAt });
}
